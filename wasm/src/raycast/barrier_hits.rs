//! How the Define Barrier behaviors on a region side or face crossed treat the ray: blocked, limited, let through by a
//! threshold, or attenuated.

use super::*;

impl Query<'_> {
	/// One let through by an attenuating barrier runs out further on, which blocks.
	pub(super) fn add_barrier_hit(&mut self, mut hit: Hit, result: Option<&BarrierResult>) {
		let attenuation_t = result.map_or(f64::NAN, |result| result.attenuation_t);
		let is_attenuated = !hit.blocking && !attenuation_t.is_nan();
		hit.attenuated = is_attenuated;
		let (document, deciding) = (hit.document, result.and_then(|result| result.deciding));
		self.add_hit(hit);
		if is_attenuated && attenuation_t <= self.bounds.t_max {
			self.add_attenuation_hit(document, attenuation_t, deciding);
		}
	}

	/// As a wall would. deciding is the barrier that decided the crossing: the first that blocks, else limits, else the nearest
	/// attenuating one, else the first the ray passes without effect.
	pub(super) fn resolve_barriers(&self, barriers: &[usize], is_entering: bool, distance_to_barrier: &mut impl FnMut() -> f64, t: f64) -> BarrierResult {
		let mut result = BarrierResult { normal: -1, limited: -1, attenuation_t: f64::NAN, deciding: None };
		let (mut normal_barrier, mut limited_barrier, mut attenuating_barrier, mut passed_barrier) = (None, None, None, None);
		let mut distance: Option<f64> = None;
		for &index in barriers {
			let barrier = &self.scene.barriers[index];
			let sense = barrier.senses[self.type_index];
			if sense == SENSE_NONE {
				continue;
			}
			let direction = if barrier.direction == BarrierDirection::Both {
				CrossedDirection::Both
			} else if (barrier.direction == BarrierDirection::In) == is_entering {
				CrossedDirection::Towards
			} else {
				CrossedDirection::Away
			};
			let crossed = DecidingBarrier { sense, direction };
			if !self.barrier_blocks_this_way(barrier.direction, is_entering) {
				passed_barrier = passed_barrier.or(Some(crossed));
				continue;
			}
			let threshold = barrier.thresholds[self.type_index];
			if self.use_threshold && threshold != 0.0 && sense >= SENSE_PROXIMITY {
				let distance = *distance.get_or_insert_with(&mut *distance_to_barrier);
				match threshold_reach(sense, threshold, barrier.attenuation, distance, self.radius, self.external_radius, self.attenuation_multiplier) {
					Some(reach) if reach == f64::INFINITY => {
						passed_barrier = passed_barrier.or(Some(crossed));
						continue;
					}
					reach => {
						// attenuated: the ray runs out at its reach (the nearest of them), or is restricted here if that is not past it
						let attenuation_t = reach.map_or(f64::NAN, |reach| reach / self.ray_length);
						if attenuation_t > t {
							if !(attenuation_t >= result.attenuation_t) {
								result.attenuation_t = attenuation_t;
								attenuating_barrier = Some(crossed);
							}
							continue;
						}
					}
				}
			}
			if sense == SENSE_LIMITED {
				if result.limited < 0 {
					result.limited = barrier.behavior;
					limited_barrier = Some(crossed);
				}
			} else if result.normal < 0 {
				result.normal = barrier.behavior;
				normal_barrier = Some(crossed);
			}
		}
		result.deciding = normal_barrier.or(limited_barrier).or(attenuating_barrier).or(passed_barrier);
		result
	}

	/// As for one-way walls, edgeDirectionMode reverses (REVERSED) or ignores (BOTH) a one-way barrier's direction.
	pub(super) fn barrier_blocks_this_way(&self, direction: BarrierDirection, is_entering: bool) -> bool {
		if direction == BarrierDirection::Both || self.edge_direction_mode == EdgeDirectionMode::Both {
			return true;
		}
		((direction == BarrierDirection::In) == is_entering) != (self.edge_direction_mode == EdgeDirectionMode::Reversed)
	}
}
