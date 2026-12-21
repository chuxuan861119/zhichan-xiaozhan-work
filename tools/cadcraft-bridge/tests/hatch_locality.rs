use patent_cadcraft_bridge::CadcraftSession;
use serde_json::{Value, json};
use std::fmt::Write;

fn run(s: &mut CadcraftSession, cmd: &str, params: Value) -> Value {
    serde_json::from_str(&s.execute(cmd, &params.to_string()).unwrap()).unwrap()
}

#[test]
fn short_nonboundary_line_inside_outer_does_not_shrink_automatic_gap() {
    let mut s = CadcraftSession::new();
    for (a, b) in [
        ([0., 0.], [10., 0.]),
        ([10., 0.], [10., 10.]),
        ([10., 10.], [0., 10.]),
        ([0., 10.], [0., 0.005]),
        ([3., 3.], [3.2, 3.]),
    ] {
        run(&mut s, "line", json!({"points":[a,b]}));
    }
    let preview = run(
        &mut s,
        "bridge.preview_modify",
        json!({"compact":true,"command":"hatch","params":{"pattern":"SOLID","points":[[2.,2.]]}}),
    );
    assert_eq!(preview["acceptedPointIndices"], json!([0]));
}

#[test]
fn point_trace_over_drawing_segment_limit_retains_local_island() {
    let mut text = String::from(
        "0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n",
    );
    for i in 0..15002 {
        let (x, y, w) = if i == 15001 {
            (3, 3, 2)
        } else {
            ((i % 128) * 12, (i / 128) * 12, 10)
        };
        writeln!(
            text,
            "0\nLWPOLYLINE\n5\n{:x}\n100\nAcDbEntity\n8\n0\n100\nAcDbPolyline\n90\n4\n70\n1",
            512 + i
        )
        .unwrap();
        for (a, b) in [(x, y), (x + w, y), (x + w, y + w), (x, y + w)] {
            writeln!(text, "10\n{a}\n20\n{b}").unwrap();
        }
    }
    text.push_str("0\nENDSEC\n0\nEOF\n");
    let mut s = CadcraftSession::new();
    s.load_dxf(text.as_bytes()).unwrap();
    let params = json!({"pattern":"SOLID","points":[[1.,1.]]});
    let preview = run(
        &mut s,
        "bridge.preview_modify",
        json!({"compact":true,"command":"hatch","params":params}),
    );
    assert_eq!(preview["acceptedPointIndices"], json!([0]));
    let res = run(&mut s, "hatch", params);
    let entity = preview["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["handle"] == res["handle"])
        .unwrap();
    assert_eq!(entity["geometry"]["loops"].as_array().unwrap().len(), 2);
}

#[test]
fn over_budget_local_geometry_is_not_reported_as_an_open_contour() {
    let mut text = String::from(
        "0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n5\n200\n100\nAcDbEntity\n8\n0\n100\nAcDbPolyline\n90\n60004\n70\n1\n",
    );
    for _ in 0..15001 {
        for (x, y) in [(0, 0), (10, 0), (10, 10), (0, 10)] {
            writeln!(text, "10\n{x}\n20\n{y}").unwrap();
        }
    }
    text.push_str("0\nENDSEC\n0\nEOF\n");
    let mut s = CadcraftSession::new();
    s.load_dxf(text.as_bytes()).unwrap();
    let params = json!({"pattern":"SOLID","points":[[2.,2.]]});
    for (cmd, p) in [
        (
            "bridge.preview_modify",
            json!({"command":"hatch","compact":true,"params":params}),
        ),
        ("hatch", params),
    ] {
        let err = s
            .execute(cmd, &p.to_string())
            .expect_err("local complexity budget must be explicit");
        assert!(err.contains("局部边界过于复杂"), "{err}");
    }
}
