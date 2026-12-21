//! Patent CAD hatch adaptation. Work on a disposable document until validation
//! succeeds, then publish one undoable operation, including boundary edits.
use cadcraft_engine::{
    Session, Snapshot,
    doc::{Drawing, Entity, EntityKind, Handle, Hatch, HatchLoop, entity_bounds, library},
    geom::{Bounds2, PolyVertex, Polyline, Vec2},
    render,
    spatial::{SpatialIndex, index_store},
};
use serde_json::{Value, json};
use std::sync::Arc;

fn handles(p: &Value, key: &str) -> Vec<Handle> {
    p[key]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|h| h.as_str().and_then(Handle::parse_hex))
        .collect()
}

// Point picks derive their automatic tolerance from actual traced sources in
// the engine. For object selection the caller already supplied those handles.
fn selected_limit(d: &Drawing, selected: &[Handle]) -> f64 {
    selected
        .iter()
        .filter_map(|h| d.entity(*h))
        .filter(|e| {
            d.is_visible(e)
                && matches!(
                    e.kind,
                    EntityKind::Line(_)
                        | EntityKind::Arc(_)
                        | EntityKind::Circle(_)
                        | EntityKind::Ellipse(_)
                        | EntityKind::LwPolyline(_)
                        | EntityKind::Polyline3d(_)
                        | EntityKind::Spline(_)
                        | EntityKind::Insert(_)
                )
        })
        .map(|e| entity_bounds(d, e, 0))
        .map(|b| b.width().max(b.height()))
        .filter(|span| span.is_finite() && *span > 1e-9)
        .map(|span| span * 0.001)
        .fold(0.05, f64::min)
}

fn gap_boundary(d: &Drawing, e: &Entity) -> bool {
    d.is_visible(e)
        && !matches!(
            e.kind,
            EntityKind::Hatch(_)
                | EntityKind::Text(_)
                | EntityKind::MText(_)
                | EntityKind::Dimension(_)
                | EntityKind::Image(_)
                | EntityKind::Wipeout(_)
        )
}

fn may_supply_gap(e: &Entity) -> bool {
    match &e.kind {
        EntityKind::LwPolyline(poly) => !poly.closed,
        EntityKind::Circle(_) => false,
        _ => true,
    }
}

pub(crate) struct GapDiagnostics {
    index: Option<Arc<SpatialIndex>>,
    // Expanded insert arrays and other renderer-backed outlines can extend
    // beyond the generic index boxes. Don't drop their possible T-junctions.
    extra: Vec<(u32, Bounds2)>,
    neighborhood: Option<GapNeighborhood>,
}

struct GapNeighborhood {
    sources: Vec<u32>,
    size: f64,
    ends: Vec<Vec2>,
}

impl GapDiagnostics {
    pub(crate) fn new(d: &Drawing) -> Self {
        let mut open = false;
        let mut extra = Vec::new();
        for (i, e) in d
            .model
            .iter()
            .enumerate()
            .filter(|(_, e)| gap_boundary(d, e))
        {
            open |= may_supply_gap(e);
            if matches!(e.kind, EntityKind::Insert(_) | EntityKind::MLeader(_)) {
                extra.push((i as u32, entity_bounds(d, e, 0)));
            }
        }
        Self {
            index: open.then(|| index_store(d, &d.model)),
            extra,
            neighborhood: None,
        }
    }

    /// A pick near dense small outlines should not adopt the scale of a
    /// distant outline, nor ask the split graph to process the entire drawing.
    fn scope(&self, d: &Drawing, point: Vec2, gap: f64) -> Option<(Bounds2, f64)> {
        let index = self.index.as_ref()?;
        let center = Bounds2::new(point, point);
        let mut search = 0.05;
        for _ in 0..64 {
            let window = center.expand(search);
            let nearby = index.query(&window, false)?;
            let nearest = nearby
                .iter()
                .filter(|&&i| index.entity(i).is_some_and(|e| gap_boundary(d, e)))
                .map(|&i| index.bounds(i))
                .chain(
                    self.extra
                        .iter()
                        .map(|&(_, b)| b)
                        .filter(|b| b.intersects(&window)),
                )
                .filter(|b| !b.is_empty())
                .map(|b| {
                    let distance = (b.min.x - point.x)
                        .max(point.x - b.max.x)
                        .max(b.min.y - point.y)
                        .max(point.y - b.max.y)
                        .max(0.0);
                    (distance, b)
                })
                .min_by(|a, b| a.0.total_cmp(&b.0));
            if let Some((distance, closest)) = nearest {
                let size = (closest.width() + closest.height())
                    .max(distance * 2.0)
                    .max(1e-6);
                let short = closest.width().min(closest.height());
                let span = if short > 0.0 { short } else { size };
                let window = center.expand(span.max(distance).max(gap) * 2.0);
                // If the nearest geometry is small and far away, it is only
                // relevant if nearby boundaries together surround the pick.
                if distance > (closest.width() + closest.height()).max(gap) * 2.0 {
                    let around = index
                        .query(&window, false)?
                        .into_iter()
                        .filter(|&i| index.entity(i).is_some_and(|e| gap_boundary(d, e)))
                        .map(|i| index.bounds(i))
                        .fold(Bounds2::EMPTY, |a, b| a.union(&b));
                    if !around.expand(gap).contains(point) {
                        return None;
                    }
                }
                return Some((window, size));
            }
            search *= 4.0;
        }
        None
    }

    /// Potential small gaps, not a claim that every open outline can be repaired.
    pub(crate) fn points(&mut self, d: &Drawing, p: &Value) -> Value {
        let Some(point) = p["points"].as_array().and_then(|ps| ps.last()) else {
            return json!([]);
        };
        let Some((x, y)) = point[0].as_f64().zip(point[1].as_f64()) else {
            return json!([]);
        };
        let point = Vec2::new(x, y);
        let gap = p["gapTolerance"].as_f64().unwrap_or(0.0);
        let Some((window, size)) = self.scope(d, point, gap) else {
            return json!([]);
        };
        let index = self.index.as_ref().unwrap();
        let tol = (size * 1e-9).max(1e-9);
        let tess = size / 20_000.0;
        let Some(mut sources) = index.query(&window.expand(tol + tess), true) else {
            return json!([]);
        };
        sources.extend(self.extra.iter().map(|&(i, _)| i));
        sources.sort_unstable();
        sources.dedup();
        sources.retain(|&i| index.entity(i).is_some_and(|e| gap_boundary(d, e)));
        if !self
            .neighborhood
            .as_ref()
            .is_some_and(|n| n.sources == sources && n.size == size)
        {
            let mut ends = Vec::new();
            // Closed curves can terminate an open stroke at a T-junction;
            // include them in the same split-intersection graph as the tracer.
            if sources
                .iter()
                .filter_map(|&i| index.entity(i))
                .any(|e| may_supply_gap(e))
            {
                let polys = sources
                    .iter()
                    .filter_map(|&i| index.entity(i))
                    .flat_map(|e| {
                        if matches!(e.kind, EntityKind::Insert(_)) {
                            let list = render::build_entities(
                                d,
                                std::iter::once(e.as_ref()),
                                &render::Options {
                                    tolerance: tess,
                                    text: false,
                                    ..Default::default()
                                },
                            );
                            list.prims
                                .iter()
                                .filter(|p| matches!(p.kind, render::Kind::Polyline))
                                .map(|p| list.points(p).to_vec())
                                .collect()
                        } else {
                            cadcraft_engine::select::hit_polylines(d, e, tess)
                        }
                    })
                    .collect::<Vec<_>>();
                ends = cadcraft_engine::geom::region::boundary_open_ends(&polys, tol);
            }
            self.neighborhood = Some(GapNeighborhood {
                sources,
                size,
                ends,
            });
        }
        let ends = &self.neighborhood.as_ref().unwrap().ends;
        gap_markers(ends, point, &window, tol, gap.max(size * 0.02))
    }
}

fn gap_markers(ends: &[Vec2], point: Vec2, window: &Bounds2, tol: f64, max_gap: f64) -> Value {
    let mut pairs = Vec::new();
    let mut budget = 200_000usize;
    for (i, a) in ends.iter().enumerate() {
        if !window.contains(*a) {
            continue;
        }
        for (j, b) in ends.iter().enumerate().skip(i + 1) {
            if budget == 0 {
                break;
            }
            budget -= 1;
            if !window.contains(*b) {
                continue;
            }
            let distance = a.dist(*b);
            if distance > tol && distance <= max_gap {
                pairs.push((a.mid(*b).dist(point), i, j));
            }
        }
        if budget == 0 {
            break;
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut used = std::collections::HashSet::new();
    let mut markers = Vec::new();
    for (_, i, j) in pairs {
        if used.contains(&i) || used.contains(&j) {
            continue;
        }
        used.insert(i);
        used.insert(j);
        markers.extend([[ends[i].x, ends[i].y], [ends[j].x, ends[j].y]]);
        if markers.len() >= 8 {
            break;
        }
    }
    json!(markers)
}

pub fn swatches(s: &mut Session) -> Result<Value, String> {
    let catalog = s
        .execute("hatch.patterns", &json!({}))
        .map_err(|e| e.to_string())?;
    let names = catalog["standard"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    let d = s.doc().map_err(|e| e.to_string())?;
    Ok(json!(names.map(|name| {
        let lines = library::pattern_for(d, name).map(|p| render::pattern_swatch(&p.lines, 64.0)).unwrap_or_default();
        json!({"name":name,"solid":name == "SOLID","lines":lines.iter().map(|line|line.iter().map(|p|[p.x,p.y]).collect::<Vec<_>>()).collect::<Vec<_>>()})
    }).collect::<Vec<_>>()))
}

// A traced circle is a cyclic polygon at the space's trace tolerance. Compare
// every vertex in order: points merely lying on a circle can form a clipped
// face with a chord or a completely different inscribed polygon.
fn traced_circle(l: &HatchLoop, c: &cadcraft_engine::doc::Circle, tol: f64) -> bool {
    let center = c.center.xy();
    let eps = (c.radius * 1e-9).min(1e-7);
    if l.vertices.len() == 2 {
        let [a, b] = [l.vertices[0], l.vertices[1]];
        return (a.bulge.abs() - 1.0).abs() < 1e-9
            && (a.bulge - b.bulge).abs() < 1e-9
            && a.p.mid(b.p).near(center, eps)
            && (a.p.dist(center) - c.radius).abs() <= eps;
    }
    if l.vertices.len() < 3
        || (l.vertices[0].p.dist(center) - c.radius).abs() > eps
        || l.vertices.iter().any(|v| v.bulge != 0.0)
    {
        return false;
    }
    let mut trace = Vec::new();
    cadcraft_engine::geom::Circle::new(center, c.radius).tessellate(tol, &mut trace);
    trace.pop(); // closing vertex
    let n = trace.len();
    if n != l.vertices.len() {
        return false;
    }
    let Some(start) = trace.iter().position(|p| p.near(l.vertices[0].p, eps)) else {
        return false;
    };
    [1, n - 1].iter().any(|step| {
        l.vertices
            .iter()
            .enumerate()
            .all(|(i, v)| v.p.near(trace[(start + i * step) % n], eps))
    })
}

// The upstream region tracer tessellates ellipses with a different tolerance
// from its association verifier. Only recover a full ellipse whose vertices
// lie on that exact curve; overlapping or partial outlines are not adopted.
fn repair_curve_sources(d: &Drawing, handle: Handle, h: &mut Hatch, picked: bool) {
    let Some((space, store)) = d
        .space_of(handle)
        .and_then(|sp| d.space(&sp).map(|s| (sp, s)))
    else {
        return;
    };
    let mut trace_tol = None;
    for l in &mut h.loops {
        // The graph records only one owner of coincident edges. Even a
        // verified existing link is not authoritative for a *picked* circle.
        if !l.sources.is_empty() && !(picked && circle_geometry(l).is_some()) {
            continue;
        }
        let tol = *trace_tol.get_or_insert_with(|| {
            let b = d.extents(&space);
            (b.width() + b.height()).max(1e-9) / 20_000.0
        });
        let mut circles = store.iter().filter(|e| d.is_visible(e)).filter_map(|e| {
            if let EntityKind::Circle(c) = &e.kind
                && traced_circle(l, c, tol)
            {
                Some((e.handle, c))
            } else {
                None
            }
        });
        if let Some((source, c)) = circles.next() {
            let unique = circles.next().is_none();
            l.sources.clear();
            if unique {
                let center = c.center.xy();
                let bounds = cadcraft_engine::geom::Circle::new(center, c.radius).bounds();
                // Sharing an interval is ambiguous; sharing only a vertex is not.
                let shared = store.iter().any(|e| {
                    if !d.is_visible(e)
                        || matches!(
                            e.kind,
                            EntityKind::Circle(_)
                                | EntityKind::Hatch(_)
                                | EntityKind::Text(_)
                                | EntityKind::MText(_)
                                | EntityKind::Dimension(_)
                                | EntityKind::Wipeout(_)
                        )
                        || !entity_bounds(d, e, 0).intersects(&bounds)
                    {
                        return false;
                    }
                    let eps = (c.radius * 1e-9).min(1e-7);
                    if let EntityKind::Arc(a) = &e.kind {
                        return a.center.xy().near(center, eps)
                            && (a.radius - c.radius).abs() <= eps;
                    }
                    let shares_rim = |p: &[Vec2]| {
                        p.windows(2).any(|ab| {
                            (ab[0].dist(center) - c.radius).abs() <= eps
                                && (ab[1].dist(center) - c.radius).abs() <= eps
                                && !ab[0].near(ab[1], eps)
                                && c.radius - ab[0].mid(ab[1]).dist(center) <= tol + eps
                        })
                    };
                    // INSERT picking includes a selection box; use the same
                    // rendered geometry that the region tracer actually saw.
                    if matches!(e.kind, EntityKind::Insert(_)) {
                        let list = render::build_entities(
                            d,
                            std::iter::once(e.as_ref()),
                            &render::Options {
                                tolerance: tol,
                                text: false,
                                ..Default::default()
                            },
                        );
                        return list.prims.iter().any(|p| {
                            matches!(p.kind, render::Kind::Polyline) && shares_rim(list.points(p))
                        });
                    }
                    cadcraft_engine::select::hit_polylines(d, e, tol)
                        .iter()
                        .any(|p| shares_rim(p))
                });
                if !shared {
                    l.sources = vec![source];
                    l.vertices = vec![
                        PolyVertex::with_bulge(center - Vec2::X * c.radius, 1.0),
                        PolyVertex::with_bulge(center + Vec2::X * c.radius, 1.0),
                    ];
                }
            }
            continue;
        }
        if !l.sources.is_empty() {
            continue;
        }
        for e in store.iter().filter(|e| d.is_visible(e)) {
            if let EntityKind::LwPolyline(p) = &e.kind {
                let n = l.vertices.len();
                if p.closed
                    && n == p.vertices.len()
                    && (0..n).any(|offset| {
                        (0..n).all(|i| {
                            l.vertices[i].p.near(p.vertices[(i + offset) % n].p, 1e-7)
                                && (l.vertices[i].bulge - p.vertices[(i + offset) % n].bulge).abs()
                                    < 1e-9
                        })
                    })
                {
                    l.sources = vec![e.handle];
                    break;
                }
            }
            if l.vertices.len() < 12 {
                continue;
            }
            let EntityKind::Ellipse(el) = &e.kind else {
                continue;
            };
            let curve = cadcraft_engine::geom::Ellipse {
                center: el.center.xy(),
                major: el.major.xy(),
                ratio: el.ratio,
                start: el.start,
                end: el.end,
            };
            if !curve.is_full() {
                continue;
            }
            let a = el.major.xy().len();
            if a <= 0.0 || el.ratio <= 0.0 {
                continue;
            }
            let u = el.major.xy() / a;
            let normal: Vec<Vec2> = l
                .vertices
                .iter()
                .map(|v| {
                    let q = v.p - el.center.xy();
                    Vec2::new(
                        (q.x * u.x + q.y * u.y) / a,
                        (-q.x * u.y + q.y * u.x) / (a * el.ratio),
                    )
                })
                .collect();
            if normal.iter().all(|p| (p.len2() - 1.0).abs() < 1e-4)
                && cadcraft_engine::geom::shoelace(&normal).abs() > 3.10
            {
                let mut points = Vec::new();
                curve.tessellate(a * 1e-3, &mut points);
                points.pop();
                l.vertices = points.into_iter().map(PolyVertex::new).collect();
                l.sources = vec![e.handle];
                break;
            }
        }
    }
    h.associative = h.loops.iter().all(|l| !l.sources.is_empty());
}

pub(crate) fn density(d: &Drawing, h: &Hatch) -> Result<(), String> {
    if h.solid {
        return Ok(());
    }
    let bounds = Bounds2::from_points(h.loops.iter().flat_map(|l| {
        Polyline {
            vertices: l.vertices.clone(),
            closed: true,
        }
        .tessellate(1e-3)
    }));
    let lines = if h.pattern_lines.is_empty() {
        library::pattern_for(d, &h.pattern)
            .map(|p| p.lines)
            .unwrap_or_default()
    } else {
        h.pattern_lines.clone()
    };
    let mut estimated = 0.0;
    for line in lines {
        let pitch = line.delta.1.abs() * h.scale;
        if pitch <= 0.0 {
            continue;
        }
        let angle = line.angle.to_radians() + h.angle;
        let span = bounds.width() * angle.sin().abs() + bounds.height() * angle.cos().abs();
        let families = span / pitch;
        // Match the renderer's finite full-document family budget. Otherwise
        // it silently skips a too-dense family and exports an empty fill.
        if families > 19_998.0 {
            return Err("剖面线过密，请增大填充比例或缩小填充区域。".into());
        }
        let dash = line.dashes.iter().map(|d| d.abs()).sum::<f64>() * h.scale;
        let runs = if dash > 0.0 {
            (bounds.width() + bounds.height()) / dash * (line.dashes.len().max(1) as f64)
        } else {
            1.0
        };
        estimated += (families + 2.0) * runs.max(1.0);
    }
    if estimated > 200_000.0 {
        return Err("剖面线过密，请增大填充比例或缩小填充区域。".into());
    }
    Ok(())
}

fn boundary_roles(loops: &mut [HatchLoop]) -> Result<Vec<Vec<Vec2>>, String> {
    if loops.len() > 2000 {
        return Err("填充边界过多，请分批修改。".into());
    }
    let polygons: Vec<Vec<Vec2>> = loops
        .iter()
        .map(|l| {
            Polyline {
                vertices: l.vertices.clone(),
                closed: true,
            }
            .tessellate(1e-3)
        })
        .collect();
    for (i, l) in loops.iter_mut().enumerate() {
        let probe = polygons[i].first().copied().unwrap_or(Vec2::ZERO);
        let depth = polygons
            .iter()
            .enumerate()
            .filter(|(j, p)| *j != i && cadcraft_engine::geom::point_in_polygon(p, probe))
            .count();
        l.outer = depth % 2 == 0;
    }
    Ok(polygons)
}

pub fn execute(s: &mut Session, command: &str, p: &Value) -> Result<Value, String> {
    execute_checked(s, command, p, false)
}

pub fn preview(s: &mut Session, command: &str, p: &Value) -> Result<Value, String> {
    execute_checked(s, command, p, true)
}

fn execute_checked(
    s: &mut Session,
    command: &str,
    p: &Value,
    preview: bool,
) -> Result<Value, String> {
    let before = s.state().map_err(|e| e.to_string())?.clone();
    let mut work = Session::empty();
    work.new_drawing(true);
    *work.state_mut().map_err(|e| e.to_string())? = before.clone();
    let gap = p
        .get("gapTolerance")
        .map(|gap| {
            gap.as_f64()
                .filter(|g| g.is_finite() && (0.0..=5000.0).contains(g))
                .ok_or("缺口容差须在 0 至 5000 之间。")
        })
        .transpose()?;
    let target = handles(p, "handles");
    let remove = handles(p, "boundaryRemove");
    let mut additions: Vec<HatchLoop> = Vec::new();
    let mut point_validation = None;
    if p.get("boundaryAdd").is_some() || p.get("boundaryPoints").is_some() {
        let mut q = json!({"pattern":"SOLID"});
        if p.get("boundaryAdd").is_some() {
            q["handles"] = p["boundaryAdd"].clone();
        } else {
            q["points"] = p["boundaryPoints"].clone();
        }
        let created = make(&mut work, &q, preview, gap)?;
        if p.get("boundaryPoints").is_some() {
            point_validation = Some((
                created["acceptedPointIndices"].clone(),
                created["rejectedPointIndices"].clone(),
            ));
        }
        for h in handles(&created, "handles") {
            if let Some(e) = work.doc().map_err(|e| e.to_string())?.entity(h) {
                if let EntityKind::Hatch(h) = &e.kind {
                    additions.extend(h.loops.clone());
                }
            }
        }
        // Discard temporary entities and their undo record. Retain only loops.
        *work.state_mut().map_err(|e| e.to_string())? = before.clone();
    }
    let mut result = if command == "hatch" {
        make(&mut work, p, preview, gap)?
    } else {
        work.execute(command, p).map_err(|e| e.to_string())?
    };
    if let Some((accepted, rejected)) = point_validation {
        result["acceptedPointIndices"] = accepted;
        result["rejectedPointIndices"] = rejected;
    }
    let touched = if command == "hatch" {
        handles(&result, "handles")
    } else {
        target
    };
    let mut sources = Vec::new();
    for handle in touched {
        let d = work.doc().map_err(|e| e.to_string())?;
        let Some(EntityKind::Hatch(mut h)) = d.entity(handle).map(|e| e.kind.clone()) else {
            continue;
        };
        if !remove.is_empty() {
            let polygons = boundary_roles(&mut h.loops)?;
            let removed_outer: Vec<_> = h
                .loops
                .iter()
                .enumerate()
                .filter(|(_, l)| l.outer && l.sources.iter().any(|s| remove.contains(s)))
                .map(|(i, _)| polygons[i].clone())
                .collect();
            h.loops.retain(|l| {
                !l.sources.iter().any(|s| remove.contains(s))
                    && !l.vertices.first().is_some_and(|v| {
                        removed_outer
                            .iter()
                            .any(|outer| cadcraft_engine::geom::point_in_polygon(outer, v.p))
                    })
            });
        }
        for l in &additions {
            if !h
                .loops
                .iter()
                .any(|old| old.sources == l.sources && old.vertices == l.vertices)
            {
                let mut added = l.clone();
                let points = Polyline {
                    vertices: l.vertices.clone(),
                    closed: true,
                }
                .tessellate(1e-3);
                if let Some(first) = points.first() {
                    let depth = h
                        .loops
                        .iter()
                        .filter(|old| {
                            cadcraft_engine::geom::point_in_polygon(
                                &Polyline {
                                    vertices: old.vertices.clone(),
                                    closed: true,
                                }
                                .tessellate(1e-3),
                                *first,
                            )
                        })
                        .count();
                    added.outer = depth % 2 == 0;
                }
                h.loops.push(added);
            }
        }
        if !additions.is_empty() {
            boundary_roles(&mut h.loops)?;
        }
        // DXF path flags need not identify an External path (e.g. a valid
        // polyline path may have only flag 2). Infer missing roles from the
        // stored boundaries; never trace or replace imported geometry.
        if !h.loops.iter().any(|l| l.outer) {
            boundary_roles(&mut h.loops)?;
        }
        if h.loops.is_empty() || !h.loops.iter().any(|l| l.outer) {
            return Err("至少保留一个外部填充边界。".into());
        }
        if p["associative"].as_bool().unwrap_or_else(|| {
            if command == "hatch" {
                d.header.i64("HPASSOC", 1) != 0
            } else {
                h.associative
            }
        }) && (command == "hatch"
            || !additions.is_empty()
            || p["associative"].as_bool() == Some(true))
        {
            repair_curve_sources(
                d,
                handle,
                &mut h,
                p["points"].is_array() || p["boundaryPoints"].is_array(),
            );
        }
        density(d, &h)?;
        sources.push(json!({"handle":handle.hex(),"sources":h.loops.iter().flat_map(|l|l.sources.iter().map(|s|s.hex())).collect::<Vec<_>>()}));
        work.doc_mut()
            .map_err(|e| e.to_string())?
            .modify_entity(handle, |e| e.kind = EntityKind::Hatch(h))
            .map_err(|e| e.to_string())?;
    }
    result["hatches"] = json!(sources);
    if let Some(value) = before.doc.header.get("HPGAPTOL") {
        work.doc_mut()
            .map_err(|e| e.to_string())?
            .header
            .vars
            .insert("HPGAPTOL".into(), value.clone());
    } else {
        work.doc_mut()
            .map_err(|e| e.to_string())?
            .header
            .vars
            .remove("HPGAPTOL");
    }
    let doc = work.state().map_err(|e| e.to_string())?.doc.clone();
    let state = s.state_mut().map_err(|e| e.to_string())?;
    state.push_undo(Snapshot {
        label: "剖面填充".into(),
        doc: before.doc,
        selection: before.selection,
    });
    state.doc = doc;
    state.revision += 1;
    Ok(result)
}

/// Filled parity can match in disconnected nested faces. Two picks share a
/// traced face only when every island separates them in exactly the same way.
fn circle_geometry(l: &HatchLoop) -> Option<(Vec2, f64)> {
    let [a, b] = l.vertices.as_slice() else {
        return None;
    };
    ((a.bulge.abs() - 1.0).abs() < 1e-12 && (a.bulge - b.bulge).abs() < 1e-12)
        .then(|| (a.p.mid(b.p), a.p.dist(b.p) * 0.5))
}

pub(crate) enum PickedRing {
    Circle(Vec2, f64),
    Ellipse(cadcraft_engine::geom::Ellipse),
    Polygon(Vec<Vec2>),
}

impl PickedRing {
    pub(crate) fn new(d: &Drawing, space: &cadcraft_engine::doc::Space, l: &HatchLoop) -> Self {
        if let Some((center, radius)) = circle_geometry(l) {
            return Self::Circle(center, radius);
        }
        // Only the complete canonical ellipse loop has exact conic containment.
        // Clipped faces retain their traced polygon, even with an ellipse source.
        let canonical = |e: &std::sync::Arc<cadcraft_engine::doc::Entity>| {
            let EntityKind::Ellipse(el) = &e.kind else {
                return None;
            };
            let curve = cadcraft_engine::geom::Ellipse {
                center: el.center.xy(),
                major: el.major.xy(),
                ratio: el.ratio,
                start: el.start,
                end: el.end,
            };
            if !curve.is_full()
                || curve.ratio <= 0.0
                || curve.major.len2() == 0.0
                || l.vertices.first()?.p != curve.at_param(curve.start)
            {
                return None;
            }
            let mut pts = Vec::new();
            curve.tessellate(curve.major.len() * 1e-3, &mut pts);
            (pts.len() == l.vertices.len() + 1
                && l.vertices
                    .iter()
                    .zip(pts)
                    .all(|(v, p)| v.p == p && v.bulge == 0.0))
            .then_some(curve)
        };
        let curve = match l.sources.as_slice() {
            [owner] => d.entity(*owner).and_then(canonical),
            [] if l.vertices.len() >= 8 => d
                .space(space)
                .and_then(|s| s.iter().filter(|e| d.is_visible(e)).find_map(canonical)),
            _ => None,
        };
        if let Some(curve) = curve {
            return Self::Ellipse(curve);
        }
        Self::Polygon(
            Polyline {
                vertices: l.vertices.clone(),
                closed: true,
            }
            .tessellate(1e-3),
        )
    }
    fn contains(&self, p: Vec2) -> bool {
        match self {
            Self::Circle(center, radius) => p.dist(*center) < *radius,
            Self::Ellipse(curve) => {
                let q = p - curve.center;
                let u = curve.major / curve.major.len2();
                Vec2::new(q.dot(u), q.dot(u.perp()) / curve.ratio).len2() < 1.0
            }
            Self::Polygon(points) => cadcraft_engine::geom::point_in_polygon(points, p),
        }
    }
}

pub(crate) fn same_picked_face(loops: &[PickedRing], original: Vec2, next: Vec2) -> bool {
    loops.split_first().is_some_and(|(outer, islands)| {
        outer.contains(original)
            && outer.contains(next)
            && islands
                .iter()
                .all(|l| l.contains(original) == l.contains(next))
    })
}

// Upstream's Select Objects path accepts closed entities only. Join selected
// open curves into a disposable boundary without altering the user's lines.
fn make(
    s: &mut Session,
    p: &Value,
    preview: bool,
    explicit_gap: Option<f64>,
) -> Result<Value, String> {
    let d = s.doc().map_err(|e| e.to_string())?;
    if let Some(points) = p["points"].as_array() {
        let initial = s.state().map_err(|e| e.to_string())?.clone();
        let mut accepted = Vec::new();
        let mut rejected = Vec::new();
        let mut created = Vec::new();
        let mut regions: Vec<(Vec2, Vec<PickedRing>)> = Vec::new();
        let mut groups = Vec::new();
        for (index, point) in points.iter().enumerate() {
            let probe = point[0]
                .as_f64()
                .zip(point[1].as_f64())
                .map(|(x, y)| Vec2::new(x, y));
            if probe.is_some_and(|v| {
                regions
                    .iter()
                    .any(|(old, loops)| same_picked_face(loops, *old, v))
            }) {
                continue;
            }
            // Trace on an isolated snapshot. Failed/open points cannot leave entities behind.
            let before = s.state().map_err(|e| e.to_string())?.clone();
            if let Some(gap) = explicit_gap {
                s.doc_mut()
                    .map_err(|e| e.to_string())?
                    .header
                    .set_f64("HPGAPTOL", gap);
            }
            let mut q = p.clone();
            q["points"] = json!([point]);
            q["_workbenchAutoGap"] = json!(explicit_gap.is_none());
            let traced = s.execute("hatch", &q).map_err(|e| e.to_string());
            let loops = traced.as_ref().ok().map(|r| {
                handles(r, "handles")
                    .into_iter()
                    .flat_map(|h| {
                        s.doc()
                            .ok()
                            .and_then(|d| d.entity(h))
                            .and_then(|e| match &e.kind {
                                EntityKind::Hatch(h) => Some(h.loops.clone()),
                                _ => None,
                            })
                            .unwrap_or_default()
                    })
                    .collect::<Vec<_>>()
            });
            match (traced, loops) {
                (Ok(result), Some(loops)) if !loops.is_empty() => {
                    accepted.push(index);
                    if let Some(probe) = probe {
                        let doc = s.doc().map_err(|e| e.to_string())?;
                        regions.push((
                            probe,
                            loops
                                .iter()
                                .map(|l| PickedRing::new(doc, &s.space(), l))
                                .collect(),
                        ));
                    }
                    groups.push(loops);
                    created.extend(handles(&result, "handles"));
                }
                (Err(error), _) if !preview || error.contains("局部边界过于复杂") => {
                    *s.state_mut().map_err(|e| e.to_string())? = initial;
                    return Err(error);
                }
                _ => {
                    *s.state_mut().map_err(|e| e.to_string())? = before;
                    rejected.push(index);
                }
            }
        }
        let separate = p["separate"]
            .as_bool()
            .unwrap_or_else(|| initial.doc.header.i64("HPSEPARATE", 0) != 0);
        if accepted.len() > 1 && !separate {
            // Assemble the validated loops: retracing all picks using just one
            // header tolerance can change or lose a previously accepted face.
            // Each provisional hatch is already behind its own boundary, even
            // when nonassociative loops no longer carry any source handles.
            let space = s.space();
            let provisional: std::collections::HashSet<_> = created.iter().copied().collect();
            let anchor = s
                .doc()
                .map_err(|e| e.to_string())?
                .space(&space)
                .and_then(|store| {
                    store
                        .handles()
                        .into_iter()
                        .skip_while(|h| !provisional.contains(h))
                        .find(|h| !provisional.contains(h))
                });
            *s.state_mut().map_err(|e| e.to_string())? = initial;
            created = s
                .add_verified_hatch_groups(p, groups)
                .map_err(|e| e.to_string())?;
            if let (Some(h), Some(anchor), Some(store)) = (
                created.first(),
                anchor,
                s.doc_mut().map_err(|e| e.to_string())?.space_mut(&space),
            ) {
                store.move_next_to(*h, anchor, false);
            }
        }
        let mut result = json!({"handle":created.first().map(|h|h.hex()),"handles":created.iter().map(|h|h.hex()).collect::<Vec<_>>()});
        result["acceptedPointIndices"] = json!(accepted);
        result["rejectedPointIndices"] = json!(rejected);
        return Ok(result);
    }
    let selected = handles(p, "handles");
    let gap = explicit_gap.unwrap_or_else(|| selected_limit(d, &selected));
    s.doc_mut()
        .map_err(|e| e.to_string())?
        .header
        .set_f64("HPGAPTOL", gap);
    if selected.is_empty() || p.get("points").is_some() {
        return s.execute("hatch", p).map_err(|e| e.to_string());
    }
    let d = s.doc().map_err(|e| e.to_string())?;
    let open: Vec<Handle> = selected
        .iter()
        .copied()
        .filter(|h| {
            d.entity(*h).is_some_and(|e| match &e.kind {
                EntityKind::Line(_) | EntityKind::Arc(_) => true,
                EntityKind::LwPolyline(p) => !p.closed,
                EntityKind::Spline(p) => !p.closed,
                EntityKind::Ellipse(p) => !cadcraft_engine::geom::Ellipse {
                    center: p.center.xy(),
                    major: p.major.xy(),
                    ratio: p.ratio,
                    start: p.start,
                    end: p.end,
                }
                .is_full(),
                _ => false,
            })
        })
        .collect();
    if open.is_empty() {
        return s.execute("hatch", p).map_err(|e| e.to_string());
    }
    let ext = d.extents(&cadcraft_engine::doc::Space::Model);
    let size = (ext.width() + ext.height()).max(1e-6);
    let polys: Vec<Vec<Vec2>> = open
        .iter()
        .filter_map(|h| d.entity(*h))
        .flat_map(|e| cadcraft_engine::select::hit_polylines(d, e, size / 20_000.0))
        .collect();
    let outline = cadcraft_engine::geom::region::outline(
        &polys,
        (size * 1e-9).max(1e-9),
        d.header.f64("HPGAPTOL", 0.0),
    )
    .ok_or("所选线条没有形成闭合边界，请补齐缺口或点选区域内部。")?;
    let temporary = s
        .execute(
            "pline",
            &json!({"points":outline.iter().map(|p|[p.x,p.y]).collect::<Vec<_>>(),"closed":true}),
        )
        .map_err(|e| e.to_string())?;
    let temp = temporary["handle"]
        .as_str()
        .and_then(Handle::parse_hex)
        .ok_or("临时填充边界生成失败")?;
    let mut q = p.clone();
    q["handles"] = json!(
        selected
            .iter()
            .filter(|h| !open.contains(h))
            .map(|h| h.hex())
            .chain(std::iter::once(temp.hex()))
            .collect::<Vec<_>>()
    );
    let result = s.execute("hatch", &q).map_err(|e| e.to_string())?;
    s.doc_mut().map_err(|e| e.to_string())?.remove_entity(temp);
    for handle in handles(&result, "handles") {
        s.doc_mut()
            .map_err(|e| e.to_string())?
            .modify_entity(handle, |e| {
                if let EntityKind::Hatch(h) = &mut e.kind {
                    for l in &mut h.loops {
                        if l.sources.contains(&temp) {
                            l.sources = open.clone();
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(result)
}
