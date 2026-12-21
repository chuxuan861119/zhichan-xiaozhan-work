use super::*;
use cadcraft_geom::region::{Boundary, MAX_SEGMENTS, boundary_at_gap};
use rstar::primitives::{GeomWithData, Rectangle};
use rstar::{AABB, RTree};

// A closed face belongs to one connected set of edges. Padded curve boxes
// overestimate that connectivity (including endpoint snaps and gap bridges).
// If not even one connected group's extent contains the pick, it is outside,
// even if several disconnected groups block all the straight rays.
fn outside_connected_boxes(
    bounds: impl ExactSizeIterator<Item = Bounds2>,
    p: Vec2,
    pad: f64,
    mut outside_group: impl FnMut(&[usize]) -> bool,
) -> bool {
    let mut boxes = Vec::with_capacity(bounds.len());
    for b in bounds {
        let b = b.expand(pad);
        if !b.is_empty() && (!b.min.is_finite() || !b.max.is_finite()) {
            return false;
        }
        boxes.push(b);
    }
    let envelopes: Vec<_> = boxes
        .iter()
        .map(|b| {
            (!b.is_empty()).then(|| AABB::from_corners([b.min.x, b.min.y], [b.max.x, b.max.y]))
        })
        .collect();
    let tree = RTree::bulk_load(
        envelopes
            .iter()
            .enumerate()
            .filter_map(|(i, b)| Some(GeomWithData::new(Rectangle::from_aabb((*b)?), i)))
            .collect(),
    );
    let mut visited = vec![false; boxes.len()];
    let mut pending = Vec::new();
    let mut group = Vec::new();
    // Lots of overlapping boxes are inconclusive, not a reason to spend
    // quadratic time proving a miss. Leave those drawings to the tracer.
    let mut budget = boxes.len().saturating_mul(64).min(2_000_000);
    for start in 0..boxes.len() {
        if visited[start] || envelopes[start].is_none() {
            continue;
        }
        group.clear();
        visited[start] = true;
        pending.push(start);
        let mut extent = boxes[start];
        while let Some(i) = pending.pop() {
            group.push(i);
            for item in tree.locate_in_envelope_intersecting(envelopes[i].as_ref().unwrap()) {
                if budget == 0 {
                    return false;
                }
                budget -= 1;
                let j = item.data;
                if !visited[j] {
                    visited[j] = true;
                    extent = extent.union(&boxes[j]);
                    pending.push(j);
                }
            }
        }
        if extent.contains(p) && !outside_group(&group) {
            return false;
        }
    }
    true
}

fn block_rays(blocked: &mut [bool; 4], b: Bounds2, p: Vec2) {
    if b.min.y <= p.y && p.y <= b.max.y {
        blocked[0] |= b.min.x <= p.x;
        blocked[1] |= b.max.x >= p.x;
    }
    if b.min.x <= p.x && p.x <= b.max.x {
        blocked[2] |= b.min.y <= p.y;
        blocked[3] |= b.max.y >= p.y;
    }
}

// Some openings need a turn (e.g. two open loops with opposing gaps).
// Walk the free cells of a small rectangle cover, split at exact edges.
// A path through the complement is a certificate, not a raster approximation.
const MAX_COVER_BOXES: usize = 128;
fn escape_cover(boxes: &[Bounds2], p: Vec2) -> bool {
    if boxes
        .iter()
        .any(|b| b.contains(p) || b.width() <= 0.0 || b.height() <= 0.0)
    {
        return false;
    }
    let mut xs: Vec<_> = boxes.iter().flat_map(|b| [b.min.x, b.max.x]).collect();
    let mut ys: Vec<_> = boxes.iter().flat_map(|b| [b.min.y, b.max.y]).collect();
    for axis in [&mut xs, &mut ys] {
        axis.sort_unstable_by(f64::total_cmp);
        axis.dedup();
    }
    let (nx, ny) = (xs.len().saturating_sub(1), ys.len().saturating_sub(1));
    if nx * ny > 16_384 {
        return false;
    }
    let start = |axis: &[f64], coord: f64| axis.partition_point(|v| *v < coord);
    let cell_at = |axis: &[f64], coord: f64| axis.partition_point(|v| *v <= coord);
    let (ix, iy) = (cell_at(&xs, p.x), cell_at(&ys, p.y));
    if ix == 0 || iy == 0 || ix > nx || iy > ny {
        return true;
    }
    let mut blocked = vec![false; nx * ny];
    for b in boxes {
        let (left, right) = (start(&xs, b.min.x), start(&xs, b.max.x));
        for y in start(&ys, b.min.y)..start(&ys, b.max.y) {
            blocked[y * nx + left..y * nx + right].fill(true);
        }
    }
    let first = (iy - 1) * nx + ix - 1;
    if blocked[first] {
        return false;
    }
    blocked[first] = true;
    let mut next_cells = vec![first];
    while let Some(i) = next_cells.pop() {
        let (x, y) = (i % nx, i / nx);
        if x == 0 || y == 0 || x + 1 == nx || y + 1 == ny {
            return true;
        }
        for j in [i - 1, i + 1, i - nx, i + nx] {
            if !blocked[j] {
                blocked[j] = true;
                next_cells.push(j);
            }
        }
    }
    false
}

pub(super) fn pick_local(
    d: &Drawing,
    space: &Space,
    p: Vec2,
    ext: Bounds2,
    tol: f64,
    auto: bool,
) -> Result<Option<(Boundary, Vec<Handle>, Vec<Vec<Vec2>>)>> {
    let Some(store) = d.space(space) else {
        return Ok(None);
    };
    let tess = (ext.width() + ext.height()).max(1e-9) / 20000.0;
    let gap = if auto { 0.05 } else { gap_tolerance(d) };
    // Every enclosing face must cross all four axis rays out of the pick.
    // Count even boxes touched only by a possible gap bridge or snapped end.
    let pad = gap + tol * 10.0;
    let mut blocked = [false; 4];
    // Distances only seed the expanding window. Keep source order for
    // coincident edges, and include unbounded lines in every window.
    let mut candidates = Vec::new();
    let mut distances = Vec::new();
    for e in store.iter() {
        if !d.is_visible(e)
            || matches!(
                e.kind,
                EntityKind::Hatch(_)
                    | EntityKind::Wipeout(_)
                    | EntityKind::Text(_)
                    | EntityKind::MText(_)
                    | EntityKind::Dimension(_)
            )
        {
            continue;
        }
        let b = entity_bounds(d, e, 0);
        let unbounded = b.is_empty() || matches!(e.kind, EntityKind::XLine(_) | EntityKind::Ray(_));
        let certified = !unbounded
            && b.min.is_finite()
            && b.max.is_finite()
            && matches!(d.anno_draw(e), cadcraft_doc::AnnoDraw::Plain)
            && matches!(
                e.kind,
                EntityKind::Line(_)
                    | EntityKind::LwPolyline(_)
                    | EntityKind::Circle(_)
                    | EntityKind::Arc(_)
                    | EntityKind::Ellipse(_)
            );
        if blocked != [true; 4] {
            if certified {
                block_rays(&mut blocked, b.expand(pad), p);
            } else {
                // Unbounded geometry and rendered objects such as block arrays
                // do not have a certified trace box: leave them to the tracer.
                blocked = [true; 4];
            }
        }
        let dist = if unbounded {
            0.0
        } else {
            (b.min.x - p.x)
                .max(p.x - b.max.x)
                .max(b.min.y - p.y)
                .max(p.y - b.max.y)
                .max(0.0)
        };
        candidates.push((b, unbounded, certified, e));
        distances.push(dist);
    }
    if distances.is_empty() || blocked != [true; 4] {
        return Ok(None);
    }
    let mut count = 1;
    let mut verify_box: Option<Bounds2> = None;
    loop {
        let radius = if count == distances.len() {
            f64::INFINITY
        } else {
            let (_, seed, _) = distances.select_nth_unstable_by(count - 1, f64::total_cmp);
            (*seed).max(gap)
        };
        let window = verify_box
            .take()
            .unwrap_or_else(|| Bounds2::new(p, p).expand(radius));
        let mut polys = Vec::new();
        let mut owners = Vec::new();
        let mut segments = 0usize;
        let mut all = true;
        for &(bounds, unbounded, _, e) in &candidates {
            if !unbounded && !bounds.intersects(&window) {
                all = false;
                continue;
            }
            let paths = object_polys(d, e, tess, ext);
            segments = segments.saturating_add(
                paths
                    .iter()
                    .map(|v| v.len().saturating_sub(1))
                    .sum::<usize>(),
            );
            if segments > MAX_SEGMENTS {
                return Err(EngineError::Other(
                    "局部边界过于复杂，请缩小边界集合或选择边界对象。".into(),
                ));
            }
            owners.extend(std::iter::repeat_n(e.handle, paths.len()));
            polys.extend(paths);
        }
        super::pick_circle::refine_circle_pick(d, &owners, &mut polys, p);
        if polys
            .iter()
            .map(|v| v.len().saturating_sub(1))
            .sum::<usize>()
            > MAX_SEGMENTS
        {
            return Err(EngineError::Other(
                "局部边界过于复杂，请缩小边界集合或选择边界对象。".into(),
            ));
        }
        let first = boundary_at_gap(&polys, p, tol, gap);
        let found = if auto {
            first.and_then(|face| {
                // Only outlines that actually supplied a boundary count.
                // An unrelated short stroke inside the rectangle is not a source.
                let limit = face
                    .outer_sources
                    .iter()
                    .chain(face.islands.iter().flat_map(|i| i.sources.iter()))
                    .filter_map(|&i| store.get(*owners.get(i)?))
                    .map(|e| entity_bounds(d, e, 0))
                    .map(|b| b.width().max(b.height()))
                    .filter(|span| span.is_finite() && *span > 1e-9)
                    .map(|span| span * 0.001)
                    .fold(gap, f64::min);
                if limit == gap {
                    Some(face)
                } else {
                    boundary_at_gap(&polys, p, tol, limit)
                }
            })
        } else {
            first
        };
        if let Some(face) = found {
            // Don't trust a boundary built from a partial neighborhood: an
            // omitted divider or island anywhere inside could change the pick.
            let b = Bounds2::from_points(face.outer.iter().copied()).expand(gap + tol * 10.0);
            if all || window.contains_box(&b) {
                return Ok(Some((face, owners, polys)));
            }
            // Verify the actual outer box, not a pick-centred square: when
            // picking near a corner the opposite quadrant can be unrelated
            // and arbitrarily dense. Union makes verification monotonic.
            verify_box = Some(window.union(&b));
        } else if !all && count == 1 && candidates.len() > 1024 {
            // Box connectivity is only an overestimate: an open U's box
            // contains its center, but one ray still escapes its actual edges.
            // Test each possible outer group independently. Another disjoint
            // component can block that ray without joining a surrounding face.
            let mut segment_budget = MAX_SEGMENTS;
            let mut segment_boxes = vec![None; candidates.len()];
            let mut paths_for = |i: usize| -> Option<Vec<Bounds2>> {
                let e = candidates[i].3;
                let mut paths = object_polys(d, e, tess, ext);
                let owners = vec![e.handle; paths.len()];
                super::pick_circle::refine_circle_pick(d, &owners, &mut paths, p);
                let n = paths.iter().map(|path| path.len().saturating_sub(1)).sum();
                segment_budget = segment_budget.checked_sub(n)?;
                Some(
                    paths
                        .iter()
                        .flat_map(|path| {
                            path.windows(2).filter_map(|pair| {
                                (pair[0].is_finite() && pair[1].is_finite())
                                    .then(|| Bounds2::new(pair[0], pair[1]))
                            })
                        })
                        .collect(),
                )
            };
            let mut boxes = Vec::with_capacity(candidates.len());
            for (i, &(b, _, certified, _)) in candidates.iter().enumerate() {
                if certified {
                    boxes.push(b);
                } else if let Some(paths) = paths_for(i) {
                    boxes.push(paths.iter().fold(Bounds2::EMPTY, |a, b| a.union(b)));
                    segment_boxes[i] = Some(paths);
                } else {
                    break;
                }
            }
            if boxes.len() == candidates.len()
                && outside_connected_boxes(boxes.into_iter(), p, pad, |group| {
                    let mut blocked = [false; 4];
                    let mut cover = Vec::new();
                    for &i in group {
                        if segment_boxes[i].is_none() {
                            segment_boxes[i] = paths_for(i);
                        }
                        let Some(paths) = &segment_boxes[i] else {
                            return false;
                        };
                        for b in paths {
                            let b = b.expand(pad);
                            if !b.min.is_finite() || !b.max.is_finite() {
                                return false;
                            }
                            block_rays(&mut blocked, b, p);
                            if cover.len() <= MAX_COVER_BOXES {
                                cover.push(b);
                            } else if blocked == [true; 4] {
                                return false;
                            }
                        }
                    }
                    blocked != [true; 4]
                        || (cover.len() <= MAX_COVER_BOXES && escape_cover(&cover, p))
                })
            {
                return Ok(None);
            }
        }
        if all {
            return Ok(None);
        }
        count = count.saturating_mul(2).min(distances.len());
    }
}
