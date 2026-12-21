use patent_cadcraft_bridge::CadcraftSession;
use serde_json::{Value, json};
use std::fmt::Write;
fn run(s: &mut CadcraftSession, c: &str, p: Value) -> Value {
    serde_json::from_str(&s.execute(c, &p.to_string()).unwrap()).unwrap()
}
fn open_box(s: &mut CadcraftSession) {
    for (a, b) in [
        ([0., 0.], [10., 0.]),
        ([10., 0.], [10., 10.]),
        ([10., 10.], [0., 10.]),
        ([0., 10.], [0., 0.05]),
    ] {
        run(s, "line", json!({"points":[a,b]}));
    }
}
#[test]
fn gap_hover_is_read_only_and_tolerance_commit_matches_preview() {
    let mut s = CadcraftSession::new();
    open_box(&mut s);
    let bytes = s.export_dxf().unwrap();
    let before = s.scene().unwrap();
    let mut params = json!({"points":[[5,5]],"pattern":"ANSI31","scale":1,"gapTolerance":0.1});
    let preview = run(
        &mut s,
        "bridge.preview_modify",
        json!({"command":"hatch","params":params,"compact":true}),
    );
    assert_eq!(preview["acceptedPointIndices"], json!([0]));
    assert!(!preview["gapPoints"].as_array().unwrap().is_empty());
    assert_eq!(s.export_dxf().unwrap(), bytes);
    assert_eq!(s.scene().unwrap(), before);
    params["points"] = json!([[6, 5]]);
    let moved = run(
        &mut s,
        "bridge.preview_modify",
        json!({"command":"hatch","params":params,"compact":true}),
    );
    assert_eq!(moved["primitives"], preview["primitives"]);
    assert_eq!(s.scene().unwrap(), before);
    run(&mut s, "hatch", params);
    let sc: Value = serde_json::from_str(&s.scene().unwrap()).unwrap();
    assert_eq!(sc["entityCount"], 5);
    let doc = cadcraft_io::read(&s.export_dxf().unwrap(), "test.dxf").unwrap();
    assert_eq!(doc.header.f64("HPGAPTOL", 0.0), 0.0);
    run(&mut s, "undo", json!({}));
    assert_eq!(s.export_dxf().unwrap(), bytes);
    run(&mut s, "redo", json!({}));
    let saved = s.export_dxf().unwrap();
    s.load_dxf(&saved).unwrap();
    let reopened: Value = serde_json::from_str(&s.scene().unwrap()).unwrap();
    assert_eq!(reopened["entityCount"], 5);
}
#[test]
fn moving_in_cached_face_reports_gaps_nearest_the_new_pointer() {
    let mut s = CadcraftSession::new();
    run(
        &mut s,
        "pline",
        json!({"points":[[0,0],[100,0],[100,10],[0,10]],"closed":true}),
    );
    // More nearby open-end pairs than the four-pair display limit.
    for x in [2., 20., 40., 60., 80., 98.] {
        run(&mut s, "line", json!({"points":[[x,12.],[x+0.2,12.]]}));
    }
    let mut fresh = CadcraftSession::new();
    fresh.load_dxf(&s.export_dxf().unwrap()).unwrap();
    let preview = |session: &mut CadcraftSession, x: f64| {
        run(
            session,
            "bridge.preview_modify",
            json!({"command":"hatch","compact":true,"params":{"points":[[x,5]],"gapTolerance":0.1}}),
        )
    };
    let left = preview(&mut s, 1.);
    let expected = preview(&mut fresh, 99.);
    assert_eq!(left["acceptedPointIndices"], json!([0]));
    assert_eq!(expected["acceptedPointIndices"], json!([0]));
    assert_ne!(left["gapPoints"], expected["gapPoints"]);
    let moved = preview(&mut s, 99.);
    assert_eq!(moved["gapPoints"], expected["gapPoints"]);
}

#[test]
fn insufficient_tolerance_reports_gap_without_accepting_region() {
    let mut s = CadcraftSession::new();
    open_box(&mut s);
    let preview = run(
        &mut s,
        "bridge.preview_modify",
        json!({"command":"hatch","compact":true,"params":{"points":[[5,5]],"gapTolerance":0.01}}),
    );
    assert_eq!(preview["rejectedPointIndices"], json!([0]));
    assert_eq!(preview["gapPoints"].as_array().unwrap().len(), 2);
}

#[test]
fn blank_grid_corridor_ignores_distant_open_geometry_during_hover() {
    let mut dxf = String::from("0\nSECTION\n2\nENTITIES\n");
    for i in 0..12_000 {
        let (x, y) = ((i % 100) * 12, (i / 100) * 12);
        writeln!(
            dxf,
            "0\nLWPOLYLINE\n5\n{:x}\n100\nAcDbEntity\n8\n0\n100\nAcDbPolyline\n90\n4\n70\n1",
            512 + i
        )
        .unwrap();
        for (a, b) in [(x, y), (x + 10, y), (x + 10, y + 10), (x, y + 10)] {
            writeln!(dxf, "10\n{a}\n20\n{b}").unwrap();
        }
    }
    dxf.push_str(
        "0\nLINE\n5\n4000\n8\n0\n10\n1250\n20\n1400\n11\n1250.2\n21\n1400\n0\nENDSEC\n0\nEOF\n",
    );
    let mut s = CadcraftSession::new();
    s.load_dxf(dxf.as_bytes()).unwrap();
    for [x, y] in [[11., 4.], [23., 4.], [11., 16.]] {
        let preview = run(
            &mut s,
            "bridge.preview_modify",
            json!({"command":"hatch","compact":true,"params":{
                "points":[[4,4],[x,y]],"separate":true,"pattern":"SOLID"
            }}),
        );
        assert_eq!(preview["acceptedPointIndices"], json!([0]));
        assert_eq!(preview["rejectedPointIndices"], json!([1]));
        assert_eq!(preview["gapPoints"], json!([]));
    }
}

#[test]
fn visible_crossing_closes_gap_but_hidden_crossing_does_not() {
    let mut s = CadcraftSession::new();
    open_box(&mut s);
    run(
        &mut s,
        "layer.new",
        json!({"name":"bridge", "current":true}),
    );
    run(&mut s, "line", json!({"points":[[0,-1],[0,0.05]]}));
    run(&mut s, "layer.current", json!({"name":"0"}));
    let hover = |s: &mut CadcraftSession| {
        run(
            s,
            "bridge.preview_modify",
            json!({"command":"hatch","compact":true,"params":{
                "points":[[5,5]], "pattern":"SOLID", "gapTolerance":0.01
            }}),
        )
    };
    let joined = hover(&mut s);
    assert_eq!(joined["acceptedPointIndices"], json!([0]));
    assert_eq!(joined["gapPoints"], json!([]));
    run(&mut s, "layer.set", json!({"name":"bridge", "on":false}));
    let hidden = hover(&mut s);
    assert_eq!(hidden["rejectedPointIndices"], json!([0]));
    let ends = hidden["gapPoints"].as_array().unwrap();
    assert_eq!(ends.len(), 2);
    assert!(ends.contains(&json!([0.0, 0.0])));
    assert!(
        ends.iter()
            .any(|p| { p[0] == 0.0 && p[1].as_f64().is_some_and(|y| (y - 0.05).abs() < 1e-10) })
    );
    run(&mut s, "layer.set", json!({"name":"bridge", "on":true}));
    assert_eq!(hover(&mut s)["gapPoints"], json!([]));
}
