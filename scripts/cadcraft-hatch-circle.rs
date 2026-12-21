use super::*;

fn ellipse(e: &Entity) -> Option<cadcraft_geom::Ellipse> {
    let EntityKind::Ellipse(el) = &e.kind else {
        return None;
    };
    let curve = cadcraft_geom::Ellipse {
        center: el.center.xy(),
        major: el.major.xy(),
        ratio: el.ratio,
        start: el.start,
        end: el.end,
    };
    (curve.is_full() && curve.major.len2() > 0.0 && el.ratio > 0.0).then_some(curve)
}

pub(super) fn ellipse_contains(e: &Entity, p: Vec2) -> Option<bool> {
    let curve = ellipse(e)?;
    let v = p - curve.center;
    let u = curve.major / curve.major.len2();
    Some(Vec2::new(v.dot(u), v.dot(u.perp()) / curve.ratio).len2() < 1.0)
}

/// Inscribed chords can put an interior pick outside a real curve. Add its
/// radial projection to the one affected chord, without refining the entire drawing.
pub(super) fn refine_circle_pick(d: &Drawing, owners: &[Handle], polys: &mut [Vec<Vec2>], p: Vec2) {
    for (owner, path) in owners.iter().zip(polys) {
        let Some(e) = d.entity(*owner) else { continue };
        if let Some(curve) = ellipse(e) {
            if path.len() >= 4 && ellipse_contains(e, p) == Some(true) && !point_in_polygon(path, p)
            {
                let n = path.len() - 1;
                let t = curve.param_of(p);
                let fraction = (t - curve.start).rem_euclid(std::f64::consts::TAU) / curve.sweep();
                path.insert(
                    ((fraction * n as f64) as usize).min(n - 1) + 1,
                    curve.at_param(t),
                );
            }
            continue;
        }
        let EntityKind::Circle(c) = &e.kind else {
            continue;
        };
        let center = c.center.xy();
        let r = p - center;
        if path.len() < 4 || r.len2() >= c.radius * c.radius || point_in_polygon(path, p) {
            continue;
        }
        let n = path.len() - 1;
        let i = ((r.angle().rem_euclid(std::f64::consts::TAU) / std::f64::consts::TAU * n as f64)
            as usize)
            .min(n - 1);
        path.insert(i + 1, center + r.normalized() * c.radius);
    }
}

/// A cyclic match against the actual graph input (including its pick vertex).
/// A clipped face with a chord, even if every vertex lies on the circle, fails.
pub(super) fn full_outer(
    d: &Drawing,
    owners: &[Handle],
    polys: &[Vec<Vec2>],
    outer: &[Vec2],
    sources: &[usize],
) -> Option<Handle> {
    for &i in sources {
        let owner = *owners.get(i)?;
        let e = d.entity(owner)?;
        let radius = match &e.kind {
            EntityKind::Circle(c) => c.radius,
            _ => {
                if let Some(curve) = ellipse(e) {
                    curve.major.len()
                } else {
                    continue;
                }
            }
        };
        let path = polys.get(i)?;
        let n = outer.len();
        if n < 3 || path.len() != n + 1 {
            continue;
        }
        let eps = (radius * 1e-9).min(1e-7);
        let Some(start) = path[..n].iter().position(|p| p.near(outer[0], eps)) else {
            continue;
        };
        if [1, n - 1].iter().any(|step| {
            outer
                .iter()
                .enumerate()
                .all(|(j, p)| p.near(path[(start + j * step) % n], eps))
        }) {
            return Some(owner);
        }
    }
    None
}
