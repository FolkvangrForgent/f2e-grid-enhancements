//! Where a ray crosses tokens, walls, and regions' sides and faces (prism tokens share the side crossing), each crossing
//! settled by what restricts the ray there.

use super::*;

impl Query<'_> {
	// ---- tokens ----

	pub(super) fn cross_token(&mut self, index: usize) {
		let scene = self.scene;
		let token = &scene.tokens[index];
		if !self.active_levels.includes(token.level_index) {
			return;
		}
		self.tie_break = (scene.statics.len() + index) as f64;
		if let Some(Ellipsoid { center, radius }) = &token.ellipsoid {
			self.cross_ellipsoid(*center, *radius, token.document);
			return;
		}
		if self.axes & (AXIS_X | AXIS_Y) != 0 {
			self.cross_prism_sides(&token.edges, token.bottom, token.top, false, None, HitKind::Token, token.document, &[]);
		}
		if self.axes & AXIS_Z != 0 {
			self.cross_token_face(token, token.bottom);
			self.cross_token_face(token, token.top);
		}
	}

	pub(super) fn cross_token_face(&mut self, token: &Token, elevation: f64) {
		let t = self.plane_crossing_t(elevation, self.crossing_moves_later);
		if t.is_nan() {
			return;
		}
		let point = self.point_at_elevation(t, elevation);
		let nudge = if self.crossing_moves_later { 1.0 } else { -1.0 };
		if !is_point_inside_edges_toward(&token.edges, point[0], point[1], self.delta[0], self.delta[1], nudge) {
			return;
		}
		self.sub_t = nudge;
		let mut hit = Hit::new(HitKind::Token, token.document, t, point, self.horizontal_face_normal());
		hit.entering = Some((elevation == token.top) == (self.delta[2] < 0.0));
		self.add_hit(hit);
	}

	pub(super) fn cross_ellipsoid(&mut self, center: [f64; 3], radius: [f64; 3], document: i32) {
		let Some(ts) = self.ellipsoid_crossing_ts(center, radius) else { return };
		// entry then exit; a tangent ray gets both at one t
		for (root_index, t) in ts.into_iter().enumerate() {
			let root_sign = if root_index == 1 { 1.0 } else { -1.0 };
			if !(t > self.t_min) || t > self.bounds.t_max {
				continue;
			}
			let point = self.point_at(t);
			let mut hit = Hit::new(HitKind::Token, document, t, point, self.ellipsoid_normal(point, center, radius, -root_sign));
			hit.entering = Some(root_sign < 0.0);
			self.add_hit(hit);
		}
	}

	// ---- walls ----

	pub(super) fn cross_wall(&mut self, wall: &Wall) {
		// the cheap crossing test first: almost every candidate fails it
		let Some(found) = self.edge_crossing(wall.start[0], wall.start[1], wall.end[0], wall.end[1]) else { return };
		if wall.is_door && wall.is_open {
			return;
		}
		let t = found.t;
		let is_at_start = found.start_side == 0.0;
		let is_at_end = !is_at_start && found.end_side == 0.0;

		// one elevation range per level the wall is on; a ray along a floor meets the walls standing on it, not those below
		let elevation = self.origin[2] + self.delta[2] * t;
		let Some(crossed_range) = wall.elevation_ranges.iter().find(|range| self.active_levels.includes(range.level_index) && self.is_elevation_within(elevation, range.bottom, range.top, false))
		else {
			return;
		};

		// one-way walls as core decides them (ClockwiseSweepPolygon#_testEdgeInclusion); thresholds in 3D
		let sense = wall.senses[self.type_index];
		let mut direction = CrossedDirection::Both;
		let mut is_passed = false;
		if wall.edge_direction != 0 {
			// Edge#orientPoint of the ray's origin
			let orientation = (wall.start[1] - self.origin[1]) * (wall.end[0] - self.origin[0]) - (wall.start[0] - self.origin[0]) * (wall.end[1] - self.origin[1]);
			let origin_side = if orientation == 0.0 {
				0
			} else if orientation < 0.0 {
				1
			} else {
				2
			};
			let is_from_facing_side = origin_side == wall.edge_direction;
			direction = if is_from_facing_side { CrossedDirection::Away } else { CrossedDirection::Towards };
			if self.edge_direction_mode != EdgeDirectionMode::Both && (self.edge_direction_mode == EdgeDirectionMode::Normal) == is_from_facing_side {
				is_passed = true;
			}
		}
		let mut attenuation_t = f64::NAN;
		let threshold = wall.thresholds[self.type_index];
		if !is_passed && self.use_threshold && threshold != 0.0 && sense >= SENSE_PROXIMITY {
			let distance = distance_to_wall(wall.start, wall.end, crossed_range.bottom, crossed_range.top, self.origin[0], self.origin[1], self.origin[2], self.pixels_per_unit);
			match threshold_reach(sense, threshold, wall.attenuation, distance, self.radius, self.external_radius, self.attenuation_multiplier) {
				// let through, unlimited; attenuated, the ray runs out at its reach, which blocks here if not past the wall
				Some(reach) if reach == f64::INFINITY => is_passed = true,
				Some(reach) if reach / self.ray_length > t => attenuation_t = reach / self.ray_length,
				_ => {}
			}
		}
		// a wall passed without effect is only a hit for the barrier raycast
		if is_passed && !self.all_barriers {
			return;
		}
		let is_attenuated = !attenuation_t.is_nan();
		let toward_origin = if wall.normal[0] * self.delta[0] + wall.normal[1] * self.delta[1] > 0.0 { -1.0 } else { 1.0 };
		let mut hit = Hit::new(HitKind::Wall, wall.document, t, self.point_at_elevation(t, elevation), [wall.normal[0] * toward_origin, wall.normal[1] * toward_origin, 0.0]);
		hit.blocking = !is_attenuated && !is_passed;
		hit.limited = !is_passed && wall.limited_types & self.type_bit != 0;
		let barrier = DecidingBarrier { sense, direction };
		hit.barrier = Some(barrier);
		hit.attenuated = is_attenuated;
		if hit.limited && (is_at_start || is_at_end) {
			hit.wall_vertex = Some(if is_at_start { wall.start } else { wall.end });
		}
		self.add_hit(hit);
		if is_attenuated && attenuation_t <= self.bounds.t_max {
			self.add_attenuation_hit(wall.document, attenuation_t, Some(barrier));
		}
	}

	// ---- region sides and faces (prism tokens share the side crossing) ----

	/// A region side blocks or limits only through Define Barrier behaviors; tokens never block.
	pub(super) fn cross_prism_sides(&mut self, edges: &[f64], bottom: f64, top: f64, top_inclusive: bool, roof: Option<&Roof>, kind: HitKind, document: i32, barriers: &[usize]) {
		for edge in edges.as_chunks::<EDGE_STRIDE>().0.iter() {
			let Some(found) = self.edge_crossing(edge[0], edge[1], edge[EDGE_END_X], edge[EDGE_END_Y]) else { continue };
			if !found.is_counted() {
				continue;
			}
			let t = found.t;
			let elevation = self.origin[2] + self.delta[2] * t;
			// a roofed region's side reaches up to its roof where the ray crosses it
			let side_top = match roof {
				Some(roof) => roof_height(roof, self.origin[0] + self.delta[0] * t, self.origin[1] + self.delta[1] * t),
				None => top,
			};
			if !self.is_elevation_within(elevation, bottom, side_top, top_inclusive) {
				continue;
			}
			let point = self.point_at_elevation(t, elevation);
			let (normal_x, normal_y) = (edge[EDGE_NORMAL_X], edge[EDGE_NORMAL_Y]);
			let is_entering = normal_x * self.delta[0] + normal_y * self.delta[1] < 0.0;
			let toward_origin = if is_entering { 1.0 } else { -1.0 };
			// two edges counted at one corner are ordered as the shifted ray meets them, kept within (-0.5, 0.5)
			if found.is_corner() {
				let corner_is_start = found.start_side == 0.0;
				let along_x = if corner_is_start { edge[EDGE_END_X] - edge[0] } else { edge[0] - edge[EDGE_END_X] };
				let along_y = if corner_is_start { edge[EDGE_END_Y] - edge[1] } else { edge[1] - edge[EDGE_END_Y] };
				let along_ray = along_x * self.delta[0] + along_y * self.delta[1];
				let toward_side = along_x * self.delta[1] - along_y * self.delta[0];
				self.sub_t = (along_ray / toward_side).atan() / std::f64::consts::PI;
			}
			let mut hit = Hit::new(kind, document, t, point, [normal_x * toward_origin, normal_y * toward_origin, 0.0]);
			hit.entering = Some(is_entering);
			if barriers.is_empty() {
				self.add_hit(hit);
				continue;
			}
			let (origin, pixels_per_unit) = (self.origin, self.pixels_per_unit);
			let mut distance = || distance_to_side(edge, bottom, top, roof, origin[0], origin[1], origin[2], pixels_per_unit);
			let result = self.resolve_barriers(barriers, is_entering, &mut distance, t);
			if result.normal >= 0 || result.limited >= 0 {
				hit.blocking = true;
				hit.limited = result.normal < 0;
				hit.surface = if result.normal >= 0 { result.normal } else { result.limited };
			}
			hit.barrier = result.deciding;
			self.add_barrier_hit(hit, Some(&result));
		}
	}

	pub(super) fn cross_region_face(&mut self, face: &RegionFace) {
		// How fast the ray climbs above the face, per unit of t: its own climb for a flat face, less the plane's rise along the ray
		// for a sloped one. Climbing decides which way the ray crosses it, and the ties, as climbing does for a flat face.
		let climb = match face.plane {
			Some(plane) => self.delta[2] - plane.b * self.delta[0] - plane.c * self.delta[1],
			None => self.delta[2],
		};
		// an inclusive top sits a hair above its elevation (a flat region's single face does not), higher than the ray's own hair, so
		// the ray is always below it and crosses it later going up
		let is_lifted = face.top_inclusive && face.is_top && face.top > face.bottom;
		let moves_later = if is_lifted { climb > 0.0 } else { self.is_above == (climb < 0.0) };
		let t = match face.plane {
			Some(plane) => self.slope_crossing_t(plane, climb, moves_later),
			None => self.plane_crossing_t(face.elevation, moves_later),
		};
		if t.is_nan() || !self.active_levels.includes_any(&face.level_indexes) {
			return;
		}
		let point = if face.plane.is_some() { self.point_at(t) } else { self.point_at_elevation(t, face.elevation) };
		let nudge = if moves_later { 1.0 } else { -1.0 };
		if !is_point_inside_edges_toward(&face.edges, point[0], point[1], self.delta[0], self.delta[1], nudge) {
			return;
		}
		// down through the top or up through the bottom goes in; a flat region has no inside (a one-way barrier on one goes in going
		// down)
		let has_inside = face.top > face.bottom;
		let is_entering = if has_inside { face.is_top == (climb < 0.0) } else { climb < 0.0 };
		let result = if face.barriers.is_empty() {
			None
		} else {
			let (origin, pixels_per_unit, delta) = (self.origin, self.pixels_per_unit, self.delta);
			let mut distance = || distance_to_face(&face.edges, face.elevation, face.plane, origin[0], origin[1], origin[2], pixels_per_unit, delta[0], delta[1]);
			Some(self.resolve_barriers(&face.barriers, is_entering, &mut distance, t))
		};
		// core's surfaces block the types they restrict, as do barriers restricting fully; a barrier only limiting limits
		let core_surface = face.surfaces.iter().find(|surface| surface.types & self.type_bit != 0).map(|surface| surface.behavior);
		let normal_surface = core_surface.or(result.as_ref().map(|result| result.normal).filter(|&behavior| behavior >= 0));
		let limited_surface = if normal_surface.is_some() { None } else { result.as_ref().map(|result| result.limited).filter(|&behavior| behavior >= 0) };
		let normal = match face.plane {
			Some(plane) => self.slope_normal(plane, climb),
			None => self.horizontal_face_normal(),
		};
		let mut hit = Hit::new(HitKind::Region, face.document, t, point, normal);
		hit.blocking = normal_surface.is_some() || limited_surface.is_some();
		hit.limited = limited_surface.is_some();
		hit.surface = normal_surface.or(limited_surface).unwrap_or(-1);
		if has_inside {
			hit.entering = Some(is_entering);
		}
		hit.barrier = if core_surface.is_some() { Some(CORE_SURFACE_BARRIER) } else { result.as_ref().and_then(|result| result.deciding) };
		self.sub_t = nudge;
		self.add_barrier_hit(hit, result.as_ref());
	}
}
