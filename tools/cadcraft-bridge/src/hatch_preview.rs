use crate::CadcraftSession;
use cadcraft_engine::{
    Snapshot,
    doc::{Drawing, Handle},
};
use serde_json::{Value, json};
use std::{collections::HashSet, sync::Arc};

// One prepared result only. Document identity invalidates it across edits,
// restore, undo and reload; preview never mutates the live document/history.
pub(crate) struct PreparedHatch {
    base: Arc<Drawing>,
    doc: Arc<Drawing>,
    command: String,
    params: Value,
    result: Value,
    gap_diagnostics: Option<crate::hatch::GapDiagnostics>,
    prefix: Option<Prefix>,
    committable: bool,
}

fn boundary_key(p: &Value) -> Value {
    let mut p = p.clone();
    if let Some(fields) = p.as_object_mut() {
        for key in ["pattern", "scale", "angle", "style"] {
            fields.remove(key);
        }
    }
    p
}

fn same_hover_region(c: &PreparedHatch, p: &Value) -> bool {
    let Some(points) = p["points"].as_array().filter(|ps| !ps.is_empty()) else {
        return false;
    };
    let last = points.len() - 1;
    if c.command != "hatch"
        || (last > 0 && p["separate"] != true)
        || c.params["points"]
            .as_array()
            .is_none_or(|ps| ps.len() != points.len() || ps[..last] != points[..last])
        || c.result["acceptedPointIndices"]
            .as_array()
            .is_none_or(|ps| ps.len() != points.len())
        || c.result["hatches"]
            .as_array()
            .is_none_or(|hs| hs.len() != points.len())
    {
        return false;
    }
    let mut a = boundary_key(&c.params);
    let mut b = boundary_key(p);
    a.as_object_mut().unwrap().remove("points");
    b.as_object_mut().unwrap().remove("points");
    if a != b {
        return false;
    }
    let Some(next) = point(&points[last]) else {
        return false;
    };
    let Some(old) = point(&c.params["points"][last]) else {
        return false;
    };
    matches_face(&c.doc, &c.result["hatches"][last], old, next)
}

fn matches_face(doc: &Drawing, entry: &Value, old: (f64, f64), new: (f64, f64)) -> bool {
    let Some(e) = entry["handle"]
        .as_str()
        .and_then(Handle::parse_hex)
        .and_then(|h| doc.entity(h))
    else {
        return false;
    };
    let cadcraft_engine::doc::EntityKind::Hatch(h) = &e.kind else {
        return false;
    };
    use cadcraft_engine::geom::Vec2;
    let Some(space) = doc.space_of(e.handle) else {
        return false;
    };
    let loops = h
        .loops
        .iter()
        .map(|l| crate::hatch::PickedRing::new(doc, &space, l))
        .collect::<Vec<_>>();
    crate::hatch::same_picked_face(&loops, Vec2::new(old.0, old.1), Vec2::new(new.0, new.1))
}

struct Prefix {
    params: Value,
    doc: Arc<Drawing>,
    result: Value,
}

fn point(v: &Value) -> Option<(f64, f64)> {
    v[0].as_f64().zip(v[1].as_f64())
}

// Only the final (moving) point changes while hovering after a multi-pick.
// Reuse one exact prefix, scoped to its immutable base and all command options.
fn preview_separate(
    preview: &mut CadcraftSession,
    params: &Value,
    cache: &mut Option<Prefix>,
) -> Result<Value, String> {
    let points = params["points"].as_array().unwrap();
    let last = points.len() - 1;
    let mut key = params.clone();
    key["points"].as_array_mut().unwrap().pop();
    if !cache.as_ref().is_some_and(|c| c.params == key) {
        let state = preview.session.state().map_err(|e| e.to_string())?.clone();
        let prefix_result = crate::hatch::preview(&mut preview.session, "hatch", &key)?;
        if prefix_result["hatches"].as_array().map(Vec::len) != Some(last)
            || prefix_result["acceptedPointIndices"]
                .as_array()
                .map(Vec::len)
                != Some(last)
        {
            *preview.session.state_mut().map_err(|e| e.to_string())? = state;
            *cache = None;
            return crate::hatch::preview(&mut preview.session, "hatch", params);
        }
        *cache = Some(Prefix {
            params: key,
            doc: preview
                .session
                .state()
                .map_err(|e| e.to_string())?
                .doc
                .clone(),
            result: prefix_result,
        });
    }
    let prefix = cache.as_ref().unwrap();
    preview.session.state_mut().map_err(|e| e.to_string())?.doc = prefix.doc.clone();
    let mut result = prefix.result.clone();
    let entries = prefix.result["hatches"].as_array().unwrap();
    if point(&points[last]).is_some_and(|next| {
        entries
            .iter()
            .zip(points)
            .any(|(e, p)| point(p).is_some_and(|old| matches_face(&prefix.doc, e, old, next)))
    }) {
        return Ok(result);
    }
    let mut tail = params.clone();
    tail["points"] = json!([points[last]]);
    let add = match crate::hatch::preview(&mut preview.session, "hatch", &tail) {
        Ok(add) => add,
        Err(error) if error.contains("局部边界过于复杂") => {
            // Retain the confirmed prefix without pretending the unresolved
            // boundary was open. This mixed result is not committable.
            result["rejectedPointIndices"] = json!([last]);
            result["tooComplexPointIndices"] = json!([last]);
            return Ok(result);
        }
        Err(error) => return Err(error),
    };
    if add["acceptedPointIndices"]
        .as_array()
        .is_some_and(|a| !a.is_empty())
    {
        result["acceptedPointIndices"]
            .as_array_mut()
            .unwrap()
            .push(json!(last));
        for k in ["handles", "hatches"] {
            result[k]
                .as_array_mut()
                .unwrap()
                .extend(add[k].as_array().into_iter().flatten().cloned());
        }
    } else {
        result["rejectedPointIndices"] = json!([last]);
    }
    Ok(result)
}

impl CadcraftSession {
    pub(crate) fn preview_hatch(
        &mut self,
        command: &str,
        params: &Value,
    ) -> Result<String, String> {
        self.validate_edit(command, params)?;
        let mut state = self.session.state().map_err(|e| e.to_string())?.clone();
        let base = state.doc.clone();
        let mut prefix = self
            .hatch_preview
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.base, &base))
            .and_then(|c| c.prefix.take());
        let mut gap_diagnostics = self
            .hatch_preview
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.base, &base))
            .and_then(|c| c.gap_diagnostics.take());
        // A newly confirmed hover already contains the next request's fixed picks.
        if command == "hatch" && params["separate"] == true {
            if let (Some(points), Some(c)) =
                (params["points"].as_array(), self.hatch_preview.as_ref())
            {
                if points.len() >= 2
                    && c.committable
                    && c.command == command
                    && Arc::ptr_eq(&c.base, &base)
                    && c.result["acceptedPointIndices"]
                        .as_array()
                        .is_some_and(|v| v.len() == points.len() - 1)
                    && c.result["hatches"]
                        .as_array()
                        .is_some_and(|v| v.len() == points.len() - 1)
                {
                    let mut key = params.clone();
                    key["points"].as_array_mut().unwrap().pop();
                    let mut previous = c.params.clone();
                    // Separate vs joined produces the same entity for one point.
                    if points.len() == 2 {
                        previous["separate"] = json!(true);
                    }
                    if key == previous {
                        prefix = Some(Prefix {
                            params: key,
                            doc: c.doc.clone(),
                            result: c.result.clone(),
                        });
                    }
                }
            }
        }
        let cached = self.hatch_preview.as_ref().filter(|c| {
            c.committable
                && Arc::ptr_eq(&c.base, &base)
                && c.command == command
                // Replacing a pattern discards its embedded DXF definition.
                // Resolve the new choice against the original hatch, not a
                // previous preview in which that definition may be gone.
                && (command != "hatchedit" || c.params["pattern"] == params["pattern"])
                && (boundary_key(&c.params) == boundary_key(params) || same_hover_region(c, params))
                && ["pattern", "scale", "angle", "style"]
                    .iter()
                    .all(|k| c.params.get(k).is_some() == params.get(k).is_some())
        });
        let mut preview = Self::new();
        state.undo.clear();
        state.redo.clear();
        let result = if let Some(c) = cached {
            state.doc = c.doc.clone();
            *preview.session.state_mut().map_err(|e| e.to_string())? = state;
            if ["pattern", "scale", "angle", "style"]
                .iter()
                .any(|k| params.get(k) != c.params.get(k))
            {
                let mut appearance = json!({"handles": c.result["hatches"].as_array().unwrap().iter().map(|h|h["handle"].clone()).collect::<Vec<_>>()});
                for key in ["pattern", "scale", "angle", "style"] {
                    if let Some(v) = params.get(key) {
                        appearance[key] = v.clone();
                    }
                }
                crate::hatch::execute(&mut preview.session, "hatchedit", &appearance)?;
            }
            c.result.clone()
        } else {
            *preview.session.state_mut().map_err(|e| e.to_string())? = state;
            if command == "hatch"
                && params["separate"] == true
                && params["points"].as_array().is_some_and(|a| a.len() > 1)
            {
                preview_separate(&mut preview, params, &mut prefix)?
            } else {
                prefix = None;
                crate::hatch::preview(&mut preview.session, command, params)?
            }
        };
        let touched: HashSet<Handle> = result["hatches"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|h| h["handle"].as_str().and_then(Handle::parse_hex))
            .collect();
        let mut scene: Value = serde_json::from_str(&preview.scene_filtered(Some(&touched))?)
            .map_err(|e| e.to_string())?;
        scene["acceptedPointIndices"] = result["acceptedPointIndices"].clone();
        scene["rejectedPointIndices"] = result["rejectedPointIndices"].clone();
        scene["tooComplexPointIndices"] = result["tooComplexPointIndices"].clone();
        scene["gapPoints"] = if result["tooComplexPointIndices"].is_array() {
            json!([])
        } else if result["rejectedPointIndices"]
            .as_array()
            .is_some_and(|v| !v.is_empty())
            || params["gapTolerance"].as_f64().is_some_and(|v| v > 0.0)
        {
            gap_diagnostics
                .get_or_insert_with(|| crate::hatch::GapDiagnostics::new(&base))
                .points(&base, params)
        } else {
            json!([])
        };
        let committable = !touched.is_empty()
            && !result["rejectedPointIndices"]
                .as_array()
                .is_some_and(|v| !v.is_empty());
        self.hatch_preview = if !committable && prefix.is_none() && gap_diagnostics.is_none() {
            None
        } else {
            Some(PreparedHatch {
                base,
                doc: preview
                    .session
                    .state()
                    .map_err(|e| e.to_string())?
                    .doc
                    .clone(),
                command: command.into(),
                params: params.clone(),
                result,
                gap_diagnostics,
                prefix,
                committable,
            })
        };
        Ok(scene.to_string())
    }

    pub(crate) fn commit_hatch_preview(
        &mut self,
        command: &str,
        params: &Value,
    ) -> Result<Option<Value>, String> {
        let Some(c) = self.hatch_preview.take() else {
            return Ok(None);
        };
        let state = self.session.state_mut().map_err(|e| e.to_string())?;
        if !c.committable
            || c.command != command
            || c.params != *params
            || !Arc::ptr_eq(&c.base, &state.doc)
        {
            return Ok(None);
        }
        state.push_undo(Snapshot {
            label: "剖面填充".into(),
            doc: state.doc.clone(),
            selection: state.selection.clone(),
        });
        state.doc = c.doc;
        state.revision += 1;
        Ok(Some(c.result))
    }
}
