use patent_cadcraft_bridge::CadcraftSession;
use serde_json::{Value, json};
use std::fmt::Write;

fn preview(s: &mut CadcraftSession, params: Value) -> Value {
    let request = json!({"compact":true,"command":"hatch","params":params});
    serde_json::from_str(
        &s.execute("bridge.preview_modify", &request.to_string())
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn explicit_gap_can_block_an_otherwise_clear_escape_ray() {
    let mut s = CadcraftSession::new();
    for (a, b) in [
        ([0., 0.], [10., 0.]),
        ([10., 0.], [10., 4.9]),
        ([10., 5.1], [10., 10.]),
        ([10., 10.], [0., 10.]),
        ([0., 10.], [0., 0.]),
    ] {
        s.execute("line", &json!({"points":[a,b]}).to_string())
            .unwrap();
    }
    let result = preview(
        &mut s,
        json!({"pattern":"SOLID","points":[[5,5]],"gapTolerance":0.25}),
    );
    assert_eq!(result["acceptedPointIndices"], json!([0]));
}

#[test]
fn crossing_strokes_enclose_a_pick_even_when_no_entity_box_contains_it() {
    let mut s = CadcraftSession::new();
    for (a, b) in [
        ([-2000, -1000], [2000, -1000]),
        ([-2000, 1000], [2000, 1000]),
        ([-1000, -2000], [-1000, 2000]),
        ([1000, -2000], [1000, 2000]),
    ] {
        s.execute("line", &json!({"points":[a,b]}).to_string())
            .unwrap();
    }
    let result = preview(&mut s, json!({"pattern":"SOLID","points":[[0,0]]}));
    assert_eq!(result["acceptedPointIndices"], json!([0]));
}

#[test]
fn blank_grid_corridors_do_not_erase_a_valid_pick_over_the_global_budget() {
    let mut dxf = String::from("0\nSECTION\n2\nENTITIES\n");
    for i in 0..15001 {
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
    dxf.push_str("0\nENDSEC\n0\nEOF\n");
    let mut s = CadcraftSession::new();
    s.load_dxf(dxf.as_bytes()).unwrap();
    let result = preview(
        &mut s,
        json!({"pattern":"SOLID","points":[[604,604],[611,604],[604,611]]}),
    );
    assert_eq!(result["acceptedPointIndices"], json!([0]));
    assert_eq!(result["rejectedPointIndices"], json!([1, 2]));
}
