use cadcraft_engine::doc::{EntityKind, Handle, Hatch};
use patent_cadcraft_bridge::CadcraftSession;
use serde_json::{Value, json};

fn run(s: &mut CadcraftSession, command: &str, p: Value) -> Value {
    serde_json::from_str(&s.execute(command, &p.to_string()).unwrap()).unwrap()
}

fn circle(s: &mut CadcraftSession, radius: u32) -> Handle {
    Handle::parse_hex(
        run(s, "circle", json!({"center":[0,0],"radius":radius}))["handle"]
            .as_str()
            .unwrap(),
    )
    .unwrap()
}

fn nested(s: &mut CadcraftSession) -> Handle {
    circle(s, 100);
    circle(s, 60);
    circle(s, 20)
}

fn hatch(s: &CadcraftSession) -> Hatch {
    let d = cadcraft_io::read(&s.export_dxf().unwrap(), "inner.dxf").unwrap();
    d.model
        .iter()
        .find_map(|e| match &e.kind {
            EntityKind::Hatch(h) => Some(h.clone()),
            _ => None,
        })
        .unwrap()
}

#[test]
fn picked_inner_circle_follows_its_only_source_before_and_after_dxf_reopen() {
    let mut s = CadcraftSession::new();
    let inner = nested(&mut s);
    let original = s.export_dxf().unwrap();
    run(
        &mut s,
        "hatch",
        json!({"points":[[5,0]],"pattern":"ANSI31"}),
    );
    let created = hatch(&s);
    assert_eq!(created.loops.len(), 1);
    assert!(
        created.associative,
        "traced {} vertices but lost the circle handle",
        created.loops[0].vertices.len()
    );
    assert_eq!(created.loops[0].sources, vec![inner]);
    run(&mut s, "undo", json!({}));
    assert_eq!(s.export_dxf().unwrap(), original);
    run(&mut s, "redo", json!({}));
    for expected_left in [-10., 0.] {
        run(
            &mut s,
            "move",
            json!({"handles":[inner.hex()],"delta":[10,0]}),
        );
        let moved = hatch(&s);
        assert_eq!(moved.loops[0].sources, vec![inner]);
        let left = moved.loops[0]
            .vertices
            .iter()
            .map(|v| v.p.x)
            .fold(f64::INFINITY, f64::min);
        assert!(
            (left - expected_left).abs() < 1e-7,
            "{left} != {expected_left}"
        );
        let saved = s.export_dxf().unwrap();
        s.load_dxf(&saved).unwrap();
        let reopened = hatch(&s);
        assert!(reopened.associative);
        assert_eq!(reopened.loops, moved.loops);
    }
}

#[test]
fn disabled_or_ambiguous_circle_sources_are_not_inferred() {
    for mode in ["disabled", "ambiguous"] {
        let mut s = CadcraftSession::new();
        nested(&mut s);
        if mode == "ambiguous" {
            circle(&mut s, 20);
        } else {
            run(&mut s, "setvar", json!({"name":"HPASSOC","value":0}));
        }
        run(
            &mut s,
            "hatch",
            json!({"points":[[5,0]],"pattern":"ANSI31"}),
        );
        let result = hatch(&s);
        assert!(!result.associative, "{mode}");
        assert!(result.loops.iter().all(|l| l.sources.is_empty()), "{mode}");
    }
}

#[test]
fn hidden_coincident_circle_is_not_a_candidate() {
    let mut s = CadcraftSession::new();
    run(&mut s, "layer.new", json!({"name":"hidden","current":true}));
    circle(&mut s, 20);
    run(&mut s, "layer.current", json!({"name":"0"}));
    run(&mut s, "layer.set", json!({"name":"hidden","on":false}));
    let visible = nested(&mut s);
    run(
        &mut s,
        "hatch",
        json!({"points":[[5,0]],"pattern":"ANSI31"}),
    );
    assert_eq!(hatch(&s).loops[0].sources, vec![visible]);
}

#[test]
fn half_circle_with_a_line_boundary_is_not_replaced_with_the_whole_circle() {
    let mut s = CadcraftSession::new();
    let inner = nested(&mut s);
    run(&mut s, "line", json!({"points":[[0,-25],[0,25]]}));
    run(
        &mut s,
        "hatch",
        json!({"points":[[5,0]],"pattern":"ANSI31"}),
    );
    let half = hatch(&s);
    assert_ne!(half.loops[0].sources, vec![inner]);
    assert!(half.loops[0].vertices.iter().all(|v| v.p.x >= -1e-7));
}
