use patent_cadcraft_bridge::CadcraftSession;
use serde_json::{Value, json};

fn run(s: &mut CadcraftSession, command: &str, params: Value) -> Value {
    serde_json::from_str(&s.execute(command, &params.to_string()).unwrap()).unwrap()
}

fn edit(s: &mut CadcraftSession, command: &str, params: Value) -> Value {
    run(s, "bridge.edit", json!({"command":command,"params":params}))["scene"].clone()
}

fn scene(s: &CadcraftSession) -> Value {
    serde_json::from_str(&s.scene().unwrap()).unwrap()
}

fn handles(scene: &Value, key: &str) -> Vec<String> {
    scene[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["handle"].as_str().unwrap().into())
        .collect()
}

fn line_drawing(count: usize) -> Vec<u8> {
    let mut text = String::from("0\nSECTION\n2\nENTITIES\n");
    use std::fmt::Write;
    for i in 0..count {
        write!(
            text,
            "0\nLINE\n5\n{:X}\n8\n0\n10\n{i}\n20\n0\n11\n{i}\n21\n1\n",
            0x100 + i
        )
        .unwrap();
    }
    text.push_str("0\nENDSEC\n0\nEOF\n");
    text.into_bytes()
}

#[test]
fn reordering_across_shared_chunks_returns_the_actual_draw_order() {
    let mut s = CadcraftSession::new();
    s.load_dxf(&line_drawing(2200)).unwrap();
    let before = scene(&s);
    let mut expected = handles(&before, "entities");
    let last = expected.pop().unwrap();
    let delta = edit(
        &mut s,
        "draworder",
        json!({"handles":[last],"order":"under","reference":[expected[0]]}),
    );
    expected.insert(0, last);
    assert_eq!(delta["partial"], false);
    assert_eq!(handles(&delta, "entities"), expected);
    assert_eq!(handles(&delta, "primitives"), expected);
    run(&mut s, "undo", json!({}));
    assert_eq!(
        handles(&scene(&s), "entities"),
        handles(&before, "entities")
    );
    run(&mut s, "redo", json!({}));
    assert_eq!(handles(&scene(&s), "entities"), expected);
}

#[test]
fn edits_return_only_changed_geometry_in_draw_order_and_persist_it() {
    let mut s = CadcraftSession::new();
    let source = line_drawing(2200);
    s.load_dxf(&source).unwrap();
    let before = scene(&s);
    let order = handles(&before, "entities");
    let delta = edit(
        &mut s,
        "move",
        json!({"handles":[order[2049],order[11]],"delta":[0,2]}),
    );
    assert_eq!(delta["partial"], true);
    assert_eq!(
        handles(&delta, "entities"),
        [order[11].clone(), order[2049].clone()]
    );
    assert_eq!(handles(&delta, "primitives"), handles(&delta, "entities"));
    let added = edit(&mut s, "line", json!({"points":[[0,9],[5,9]]}));
    assert_eq!(added["partial"], true);
    assert_eq!(added["entityCount"], 2201);
    assert_eq!(handles(&added, "entities").len(), 1);
    let erased = edit(&mut s, "erase", json!({"handles":[order[2049],order[11]]}));
    assert_eq!(erased["partial"], true);
    assert_eq!(erased["removedHandles"], json!([order[11], order[2049]]));
    assert_eq!(erased["entities"], json!([]));
    let after = scene(&s);
    let mut reload = CadcraftSession::new();
    reload.load_dxf(&s.export_dxf().unwrap()).unwrap();
    assert_eq!(scene(&reload)["primitives"], after["primitives"]);
}

#[test]
fn layer_changes_refresh_otherwise_unchanged_entities() {
    let mut s = CadcraftSession::new();
    s.load_dxf(&line_drawing(2200)).unwrap();
    let delta = edit(&mut s, "layer.set", json!({"name":"0","on":false}));
    assert_eq!(delta["partial"], false);
    assert_eq!(delta["entities"][0]["visible"], false);
    assert_eq!(delta["primitives"], json!([]));
}

#[test]
fn block_redefinition_refreshes_existing_inserts() {
    let mut s = CadcraftSession::new();
    let line1 = run(&mut s, "line", json!({"points":[[0,0],[1,0]]}));
    run(
        &mut s,
        "block",
        json!({"name":"shared","base":[0,0],"handles":line1["handles"],"keep":"retain"}),
    );
    let inserted = run(&mut s, "insert", json!({"name":"shared","at":[10,10]}));
    let before = scene(&s);
    let line2 = run(&mut s, "line", json!({"points":[[0,0],[2,2]]}));
    let delta = edit(
        &mut s,
        "block",
        json!({"name":"shared","base":[0,0],"handles":line2["handles"],"keep":"retain"}),
    );
    assert_eq!(delta["partial"], false);
    let primitive = |s: &Value| {
        s["primitives"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["handle"] == inserted["handle"])
            .unwrap()["points"]
            .clone()
    };
    assert_ne!(primitive(&delta), primitive(&before));
    assert_eq!(primitive(&delta), json!([[10.0, 10.0], [12.0, 12.0]]));
}

#[test]
#[ignore = "manual release benchmark; run with --ignored --nocapture"]
fn benchmark_one_entity_edit_in_100k_lines() {
    let mut s = CadcraftSession::new();
    let source = line_drawing(100_000);
    s.load_dxf(&source).unwrap();
    let encoded = json!({"command":"move","params":{"handles":[format!("{:X}",0x100 + 50_000)],"delta":[0,1]}}).to_string();
    let mut times = Vec::new();
    for rep in 0..32 {
        let start = std::time::Instant::now();
        let reply = s.execute("bridge.edit", &encoded).unwrap();
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        if rep >= 2 {
            times.push(elapsed);
        }
        assert_eq!(
            serde_json::from_str::<Value>(&reply).unwrap()["scene"]["entities"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    times.sort_by(f64::total_cmp);
    eprintln!(
        "100,000 lines, {} byte synthetic DXF; bridge.edit median {:.3} ms, p90 {:.3} ms (30 warmed edits)",
        source.len(),
        times[times.len() / 2],
        times[26]
    );
}
