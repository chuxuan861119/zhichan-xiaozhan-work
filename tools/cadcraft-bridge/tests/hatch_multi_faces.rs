use patent_cadcraft_bridge::CadcraftSession;
use serde_json::{Value, json};

fn run(s: &mut CadcraftSession, command: &str, params: Value) -> Value {
    serde_json::from_str(&s.execute(command, &params.to_string()).unwrap()).unwrap()
}

fn mixed_sizes() -> CadcraftSession {
    let mut s = CadcraftSession::new();
    for (a, b) in [
        ([0., 0.], [10., 0.]),
        ([10., 0.], [10., 10.]),
        ([10., 10.], [0., 10.]),
        ([0., 10.], [0., 0.005]),
    ] {
        run(&mut s, "line", json!({"points": [a, b]}));
    }
    run(
        &mut s,
        "pline",
        json!({"points": [[20,0],[21,0],[21,1],[20,1]], "closed": true}),
    );
    s
}

fn check_picks(separate: bool) {
    let mut s = mixed_sizes();
    let before = s.export_dxf().unwrap();
    let params = json!({"points": [[5,5],[20.5,0.5]], "pattern":"SOLID", "separate":separate});
    let preview = run(
        &mut s,
        "bridge.preview_modify",
        json!({"command":"hatch","params":params,"compact":true}),
    );
    assert_eq!(preview["acceptedPointIndices"], json!([0, 1]));
    assert_eq!(s.export_dxf().unwrap(), before);
    let mut direct = mixed_sizes();
    let result = run(&mut direct, "hatch", params.clone());
    assert_eq!(result["acceptedPointIndices"], json!([0, 1]));
    assert_eq!(
        result["handles"].as_array().unwrap().len(),
        if separate { 2 } else { 1 }
    );
    run(&mut s, "hatch", params);
    assert_eq!(direct.export_dxf().unwrap(), s.export_dxf().unwrap());
    let scene: Value = serde_json::from_str(&s.scene().unwrap()).unwrap();
    let loop_count: usize = scene["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["geometry"]["loops"].as_array())
        .map(Vec::len)
        .sum();
    assert_eq!(loop_count, 2);
    run(&mut s, "undo", json!({}));
    assert_eq!(s.export_dxf().unwrap(), before);
}

#[test]
fn separate_hatches_use_the_local_tolerance_of_each_pick() {
    check_picks(true);
}

#[test]
fn combined_hatch_keeps_each_independently_accepted_boundary() {
    check_picks(false);
}

#[test]
fn combined_unlinked_fill_stays_behind_its_boundaries() {
    let mut s = CadcraftSession::new();
    for x in [0, 20] {
        run(&mut s, "circle", json!({"center":[x,0], "radius":4}));
    }
    let result = run(
        &mut s,
        "hatch",
        json!({"points":[[0,0],[20,0]], "pattern":"SOLID", "associative":false}),
    );
    let doc = cadcraft_io::read(&s.export_dxf().unwrap(), "test.dxf").unwrap();
    assert_eq!(doc.model.handles()[0].hex(), result["handle"]);
    assert_eq!(result["hatches"][0]["sources"], json!([]));
}

#[test]
fn boundary_edit_uses_the_local_tolerance_of_each_pick() {
    let mut s = mixed_sizes();
    let target = run(&mut s, "circle", json!({"center":[40,0], "radius":2}));
    let fill = run(
        &mut s,
        "hatch",
        json!({"handles":[target["handle"]], "pattern":"SOLID"}),
    );
    let params = json!({"handles":[fill["handle"]], "boundaryPoints":[[5,5],[20.5,0.5]]});
    let edited = run(&mut s, "hatchedit", params);
    assert_eq!(edited["acceptedPointIndices"], json!([0, 1]));
    let scene: Value = serde_json::from_str(&s.scene().unwrap()).unwrap();
    let entity = scene["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["handle"] == fill["handle"])
        .unwrap();
    assert_eq!(entity["geometry"]["loops"].as_array().unwrap().len(), 3);
}

#[test]
fn nested_disc_is_a_different_face_but_other_picks_in_each_face_are_duplicates() {
    for separate in [true, false] {
        let mut s = CadcraftSession::new();
        for radius in [10, 6, 2] {
            run(&mut s, "circle", json!({"center":[0,0], "radius":radius}));
        }
        let params =
            json!({"points": [[8,0],[0,0],[-8,0],[1,0]], "pattern":"SOLID", "separate":separate});
        let result = run(&mut s, "hatch", params);
        assert_eq!(result["acceptedPointIndices"], json!([0, 1]));
        assert_eq!(result["rejectedPointIndices"], json!([]));
        assert_eq!(
            result["handles"].as_array().unwrap().len(),
            if separate { 2 } else { 1 }
        );
    }
}
