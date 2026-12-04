//! How a barrier treats a source, shared by the raycast and the floor lighting's gathering: thresholds and attenuation,
//! limited senses, and one-way Define Barrier behaviors.

use crate::scene::{Barrier, BarrierDirection, SENSE_LIMITED, SENSE_NONE, SENSE_PROXIMITY};

/// A ray from a source lies a hair above it (elevationBias 'above'), so heights seen from a source are lowered by this much:
/// one level with a wall's bottom meets the wall and one level with its top does not, and a source on a face is above it.
pub const ELEVATION_HAIR: f64 = 1e-7;

/// Core's Edge#applyThreshold decides whether the barrier lets the source through (None: it restricts as usual). Attenuation is
/// core's (PointSourcePolygon's threshold shapes) as a sphere: the source reaches past the barrier by less the closer its origin
/// is to the threshold distance, never beyond `radius`.
pub fn threshold_reach(sense: u8, threshold: f64, attenuation: bool, distance_to_barrier: f64, radius: f64, external_radius: f64, attenuation_multiplier: f64) -> Option<f64> {
	let is_proximity = sense == SENSE_PROXIMITY;
	let source_distance = if is_proximity { (distance_to_barrier - external_radius).max(0.0) } else { distance_to_barrier + external_radius };
	let is_let_through = if is_proximity { source_distance < threshold } else { source_distance > threshold };
	if !is_let_through {
		return None;
	}
	if !attenuation {
		return Some(f64::INFINITY);
	}
	let radius_beyond_barrier = radius - distance_to_barrier;
	if !(radius_beyond_barrier > 0.0) {
		return Some(distance_to_barrier);
	}
	let threshold_proportion = source_distance / threshold;
	let proportion_inverse = if is_proximity { 1.0 - threshold_proportion } else { (threshold_proportion - 1.0).min(1.0) };
	let attenuation_factor = (proportion_inverse / (2.0 * (1.0 - proportion_inverse))) * attenuation_multiplier;
	Some(distance_to_barrier + (attenuation_factor * threshold).min(radius_beyond_barrier))
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum RestrictionKind {
	Normal,
	Limited,
}

/// How a barrier restricts what a source sees: reach is Infinity, or how far from the source an attenuated barrier starts hiding.
#[derive(Clone, Copy, Debug)]
pub struct Restriction {
	pub kind: RestrictionKind,
	pub reach: f64,
}

pub const OUTRIGHT: Restriction = Restriction { kind: RestrictionKind::Normal, reach: f64::INFINITY };

pub struct SourceSight {
	pub radius: f64,
	pub external_radius: f64,
	pub attenuation_multiplier: f64,
	/// false makes thresholds block outright, as core's useThreshold
	pub use_threshold: bool,
}

/// None when it lets the source through. distance_to_barrier is lazy because most barriers never need it.
pub fn restriction_seen_from(sense: u8, threshold: f64, attenuation: bool, distance_to_barrier: &mut impl FnMut() -> f64, sight: &SourceSight) -> Option<Restriction> {
	if sense == SENSE_NONE {
		return None;
	}
	if sight.use_threshold && threshold != 0.0 && sense >= SENSE_PROXIMITY {
		match threshold_reach(sense, threshold, attenuation, distance_to_barrier(), sight.radius, sight.external_radius, sight.attenuation_multiplier) {
			Some(reach) if reach == f64::INFINITY => return None,
			Some(reach) => return Some(Restriction { kind: RestrictionKind::Normal, reach }),
			None => {}
		}
	}
	Some(Restriction { kind: if sense == SENSE_LIMITED { RestrictionKind::Limited } else { RestrictionKind::Normal }, reach: f64::INFINITY })
}

/// One-way barriers apply by the way the source crosses them, as core does (edgeDirectionMode NORMAL).
pub fn barrier_restriction_seen_from(
	barriers: &[usize],
	pool: &[Barrier],
	type_index: usize,
	is_entering: bool,
	distance_to_barrier: &mut impl FnMut() -> f64,
	sight: &SourceSight,
) -> Option<Restriction> {
	let mut kind = None;
	let mut reach = f64::INFINITY;
	for &index in barriers {
		let barrier = &pool[index];
		if barrier.direction != BarrierDirection::Both && (barrier.direction == BarrierDirection::In) != is_entering {
			continue;
		}
		let Some(restriction) = restriction_seen_from(barrier.senses[type_index], barrier.thresholds[type_index], barrier.attenuation, distance_to_barrier, sight) else { continue };
		if restriction.reach != f64::INFINITY {
			reach = reach.min(restriction.reach);
		} else if restriction.kind == RestrictionKind::Normal || kind.is_none() {
			kind = Some(restriction.kind);
		}
	}
	// a barrier restricting outright wins over one that only attenuates, as for rays
	if let Some(kind) = kind {
		return Some(Restriction { kind, reach: f64::INFINITY });
	}
	(reach != f64::INFINITY).then_some(Restriction { kind: RestrictionKind::Normal, reach })
}
