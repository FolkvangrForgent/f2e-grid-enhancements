//! Regions and tokens holding an end of the tested range, which crossings alone cannot tell.

use super::*;

impl Query<'_> {
	/// Crossings cannot tell a ray starting inside a region or token from one never touching it, so each one containing a range
	/// end gets an extra hit there. A volume's hits then always alternate entering and leaving.
	pub(super) fn add_volumes_containing(&mut self, t: f64, is_ray_end: bool, regions: bool, tokens: bool) {
		let scene = self.scene;
		self.contained_t = t;
		self.contained_is_ray_end = is_ray_end;
		self.contained_point = self.point_at(t);
		let [x, y, z] = self.contained_point;
		if regions {
			let mut found = Vec::new();
			scene.volume_bvh.visit_containing(x, y, z, &mut |index| found.push(index));
			for index in found {
				self.test_region_volume(index);
			}
		}
		if tokens {
			let mut found = Vec::new();
			scene.token_bvh.visit_containing(x, y, z, &mut |index| found.push(index));
			for index in found {
				self.test_token_volume(index);
			}
		}
	}

	pub(super) fn add_inside_hit(&mut self, kind: HitKind, document: i32, order: usize) {
		let is_ray_end = self.contained_is_ray_end;
		self.tie_break = order as f64;
		self.sub_t = if is_ray_end { 2.0 } else { -2.0 };
		let mut hit = Hit::new(kind, document, self.contained_t, self.contained_point, self.back_along_ray_normal());
		hit.entering = Some(!is_ray_end);
		hit.inside = if is_ray_end { Inside::Destination } else { Inside::Origin };
		self.add_hit(hit);
	}

	pub(super) fn test_region_volume(&mut self, index: usize) {
		let scene = self.scene;
		let volume = &scene.volumes[index];
		let [x, y, elevation] = self.contained_point;
		let [min_x, min_y, _, max_x, max_y, _] = volume.bounds;
		if x < min_x || x > max_x || y < min_y || y > max_y {
			return;
		}
		let top = match volume.roof {
			Some(roof) => roof_height(&scene.roofs[roof], x, y),
			None => volume.top,
		};
		if !self.is_elevation_within(elevation, volume.bottom, top, volume.top_inclusive) || !self.active_levels.includes_any(&volume.level_indexes) {
			return;
		}
		if is_point_inside_edges_toward(&volume.edges, x, y, self.delta[0], self.delta[1], 1.0) {
			self.add_inside_hit(HitKind::Region, volume.document, index);
		}
	}

	pub(super) fn test_token_volume(&mut self, index: usize) {
		let scene = self.scene;
		let token = &scene.tokens[index];
		if !self.active_levels.includes(token.level_index) {
			return;
		}
		let [x, y, elevation] = self.contained_point;
		let is_inside = match &token.ellipsoid {
			Some(Ellipsoid { center, radius }) => {
				// in the unit-sphere frame; exactly on the surface counts as inside when heading inward
				let unit = [(x - center[0]) / radius[0], (y - center[1]) / radius[1], (elevation - center[2]) / radius[2]];
				let distance_squared = unit[0] * unit[0] + unit[1] * unit[1] + unit[2] * unit[2];
				let heading_out = (unit[0] * self.delta[0]) / radius[0] + (unit[1] * self.delta[1]) / radius[1] + (unit[2] * self.delta[2]) / radius[2];
				distance_squared < 1.0 || (distance_squared == 1.0 && heading_out < 0.0)
			}
			None => self.is_elevation_within(elevation, token.bottom, token.top, false) && is_point_inside_edges_toward(&token.edges, x, y, self.delta[0], self.delta[1], 1.0),
		};
		if is_inside {
			self.add_inside_hit(HitKind::Token, token.document, scene.volumes.len() + index);
		}
	}
}
