use cadcraft_engine::doc::{Entity, EntityStore, Handle};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Default)]
pub(crate) struct ModelDelta<'a> {
    pub(crate) changed: Vec<&'a Entity>,
    pub(crate) removed: Vec<Handle>,
    pub(crate) reordered: bool,
}

#[derive(PartialEq, Eq)]
enum DrawOrder {
    SharedChunk(usize),
    Entity(Handle),
}

impl<'a> ModelDelta<'a> {
    pub(crate) fn between(before: &EntityStore, after: &'a EntityStore) -> Self {
        if before.same_as(after) {
            return Self::default();
        }
        // Both snapshots remain alive, so equal chunk keys mean identical
        // entities in identical order. Only non-shared chunks need inspection.
        let old_keys: HashSet<_> = before.chunk_slices().map(|(key, _)| key).collect();
        let new_keys: HashSet<_> = after.chunk_slices().map(|(key, _)| key).collect();
        let old_entities: HashMap<_, _> = before
            .chunk_slices()
            .filter(|(key, _)| !new_keys.contains(key))
            .flat_map(|(_, items)| items.iter().map(|entity| (entity.handle, entity)))
            .collect();
        let new_handles: HashSet<_> = after
            .chunk_slices()
            .filter(|(key, _)| !old_keys.contains(key))
            .flat_map(|(_, items)| items.iter().map(|entity| entity.handle))
            .collect();

        let mut delta = Self::default();
        let mut order = Vec::new();
        for (key, items) in before.chunk_slices() {
            if new_keys.contains(&key) {
                order.push(DrawOrder::SharedChunk(key));
            } else {
                for entity in items {
                    if new_handles.contains(&entity.handle) {
                        order.push(DrawOrder::Entity(entity.handle));
                    } else {
                        delta.removed.push(entity.handle);
                    }
                }
            }
        }

        // The renderer replaces survivors in place and appends new handles.
        // Compare that projected order using a single token per shared chunk.
        let mut expected = order.into_iter().peekable();
        for (key, items) in after.chunk_slices() {
            if old_keys.contains(&key) {
                delta.reordered |= expected.next() != Some(DrawOrder::SharedChunk(key));
            } else {
                for entity in items {
                    if let Some(old) = old_entities.get(&entity.handle) {
                        delta.reordered |=
                            expected.next() != Some(DrawOrder::Entity(entity.handle));
                        if !Arc::ptr_eq(old, entity) {
                            delta.changed.push(entity);
                        }
                    } else {
                        delta.reordered |= expected.peek().is_some();
                        delta.changed.push(entity);
                    }
                }
            }
        }
        delta.reordered |= expected.next().is_some();
        delta
    }
}
