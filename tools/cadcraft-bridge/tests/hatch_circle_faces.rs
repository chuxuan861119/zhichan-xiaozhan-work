use cadcraft_engine::doc::{EntityKind, Hatch};
use patent_cadcraft_bridge::CadcraftSession;
use serde_json::{Value, json};

fn run(s: &mut CadcraftSession, cmd: &str, params: Value) -> Value {
    serde_json::from_str(&s.execute(cmd, &params.to_string()).unwrap()).unwrap()
}

fn persisted(s: &CadcraftSession) -> Hatch {
    let doc = cadcraft_io::read(&s.export_dxf().unwrap(), "test.dxf").unwrap();
    doc.model
        .iter()
        .find_map(|e| match &e.kind {
            EntityKind::Hatch(h) => Some(h.clone()),
            _ => None,
        })
        .unwrap()
}

#[test]
fn near_real_circle_edge_cold_and_warm_picks_agree_on_disk() {
    let mut drawings = vec![];
    for warm in [false, true] {
        let mut s = CadcraftSession::new();
        run(
            &mut s,
            "pline",
            json!({"points":[[-5000,-5000],[5000,-5000],[5000,5000],[-5000,5000]],"closed":true}),
        );
        let circle = run(&mut s, "circle", json!({"center":[0,0],"radius":10}));
        let before = s.export_dxf().unwrap();
        let angle = 0.183_f64;
        let params =
            json!({"pattern":"SOLID","points":[[9.99999*angle.cos(),9.99999*angle.sin()]]});
        if warm {
            for p in [json!({"pattern":"SOLID","points":[[0,0]]}), params.clone()] {
                let preview = run(
                    &mut s,
                    "bridge.preview_modify",
                    json!({"command":"hatch","params":p,"compact":true}),
                );
                assert_eq!(preview["acceptedPointIndices"], json!([0]));
            }
        }
        let result = run(&mut s, "hatch", params);
        assert_eq!(result["hatches"][0]["sources"], json!([circle["handle"]]));
        let h = persisted(&s);
        assert_eq!(h.loops.len(), 1);
        assert_eq!(h.loops[0].vertices.len(), 2);
        let saved = s.export_dxf().unwrap();
        run(&mut s, "undo", json!({}));
        assert_eq!(s.export_dxf().unwrap(), before);
        run(&mut s, "redo", json!({}));
        assert_eq!(s.export_dxf().unwrap(), saved);
        s.load_dxf(&saved).unwrap();
        assert_eq!(persisted(&s).loops, h.loops);
        drawings.push(saved);
    }
    assert_eq!(drawings[0], drawings[1]);
}

#[test]
fn near_ellipse_edge_selects_the_ellipse_with_or_without_a_warm_outer_preview() {
    for fraction in [0.98, 0.9999999] {
        for warm in [false, true] {
            let mut s = CadcraftSession::new();
            run(
                &mut s,
                "pline",
                json!({"points":[[-20,-20],[20,-20],[20,20],[-20,20]],"closed":true}),
            );
            let ellipse = run(
                &mut s,
                "ellipse",
                json!({"center":[0,0],"major":[10,0],"ratio":0.5}),
            );
            run(
                &mut s,
                "pline",
                json!({"points":[[10000,0],[10001,0],[10001,1],[10000,1]],"closed":true}),
            );
            let angle = 0.183_f64;
            let before = s.export_dxf().unwrap();
            let pick = json!({"points":[[10.*fraction*angle.cos(),5.*fraction*angle.sin()]],"pattern":"SOLID"});
            if warm {
                for params in [json!({"points":[[15,0]],"pattern":"SOLID"}), pick.clone()] {
                    let scene = run(
                        &mut s,
                        "bridge.preview_modify",
                        json!({"command":"hatch","params":params,"compact":true}),
                    );
                    assert_eq!(scene["acceptedPointIndices"], json!([0]));
                }
            }
            let result = run(&mut s, "hatch", pick);
            assert_eq!(
                result["hatches"][0]["sources"],
                json!([ellipse["handle"]]),
                "fraction={fraction} warm={warm}"
            );
            let hatch = persisted(&s);
            assert_eq!(hatch.loops.len(), 1);
            assert!(hatch.associative);
            let saved = s.export_dxf().unwrap();
            run(&mut s, "undo", json!({}));
            assert_eq!(s.export_dxf().unwrap(), before);
            run(&mut s, "redo", json!({}));
            assert_eq!(s.export_dxf().unwrap(), saved);
            s.load_dxf(&saved).unwrap();
            assert_eq!(persisted(&s).loops, hatch.loops);
            run(
                &mut s,
                "move",
                json!({"handles":[ellipse["handle"]],"delta":[3,0]}),
            );
            let moved = persisted(&s);
            assert_eq!(moved.loops[0].sources, hatch.loops[0].sources);
            assert!(
                (moved.loops[0].vertices[0].p.x - hatch.loops[0].vertices[0].p.x - 3.0).abs()
                    < 1e-8
            );
        }
    }
}

#[test]
fn external_radial_line_touch_does_not_own_circle_edges() {
    let mut s = CadcraftSession::new();
    let outer = run(&mut s, "circle", json!({"center":[0,0],"radius":20}));
    let inner = run(&mut s, "circle", json!({"center":[0,0],"radius":5}));
    run(&mut s, "line", json!({"points":[[20,0],[27,0]]}));
    run(&mut s, "line", json!({"points":[[10000,0],[10001,0]]}));
    let result = run(
        &mut s,
        "hatch",
        json!({"points":[[10,0]],"pattern":"SOLID"}),
    );
    assert_eq!(
        result["hatches"][0]["sources"],
        json!([outer["handle"], inner["handle"]])
    );
    assert!(persisted(&s).associative);
    let saved = s.export_dxf().unwrap();
    s.load_dxf(&saved).unwrap();
    run(
        &mut s,
        "move",
        json!({"handles":[outer["handle"]],"delta":[2,0]}),
    );
    let h = persisted(&s);
    assert!(h.associative);
    let ring = h.loops.iter().find(|l| l.outer).unwrap();
    assert_eq!(ring.vertices.len(), 2);
    assert!((ring.vertices[0].p.mid(ring.vertices[1].p).x - 2.).abs() < 1e-8);
    run(&mut s, "undo", json!({}));
    assert_eq!(persisted(&s).loops[0].sources, ring.sources);
}

#[test]
fn coincident_circle_pick_has_no_arbitrary_source() {
    let mut s = CadcraftSession::new();
    let first = run(&mut s, "circle", json!({"center":[0,0],"radius":10}));
    run(&mut s, "circle", json!({"center":[0,0],"radius":10}));
    let result = run(&mut s, "hatch", json!({"points":[[0,0]],"pattern":"SOLID"}));
    assert_eq!(result["hatches"][0]["sources"], json!([]));
    let original = persisted(&s);
    assert!(!original.associative);
    let saved = s.export_dxf().unwrap();
    s.load_dxf(&saved).unwrap();
    run(
        &mut s,
        "move",
        json!({"handles":[first["handle"]],"delta":[4,0]}),
    );
    assert_eq!(persisted(&s).loops, original.loops);
}
