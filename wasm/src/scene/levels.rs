//! Which of a scene's levels count. Levels are numbered by their order in the scene (scripts/crate/scene-upload.js).

/// The levels a raycast or a source counts. A document lists the indexes of the levels it is on, none meaning every level;
/// a level index of -1 (a wall's elevation range when it is on every level, a token on a level the scene does not have) is on
/// every level too.
#[derive(Clone)]
pub enum ActiveLevels {
	Every,
	Only(Vec<bool>),
}

impl ActiveLevels {
	/// The level indexes a query asks for, or every level for None.
	pub fn new(requested: Option<&[i32]>, level_count: usize) -> ActiveLevels {
		let Some(requested) = requested else { return ActiveLevels::Every };
		let mut is_active = vec![false; level_count];
		for &level in requested {
			if level >= 0 && (level as usize) < level_count {
				is_active[level as usize] = true;
			}
		}
		ActiveLevels::Only(is_active)
	}

	pub fn includes(&self, level_index: i32) -> bool {
		match self {
			ActiveLevels::Every => true,
			ActiveLevels::Only(is_active) => level_index < 0 || is_active.get(level_index as usize).copied().unwrap_or(false),
		}
	}

	pub fn includes_any(&self, level_indexes: &[i32]) -> bool {
		level_indexes.is_empty() || level_indexes.iter().any(|&level| self.includes(level))
	}
}
