//! The first point that stops each of a batch of rays: a barrier that blocks (as the raycast resolves it, thresholds, one-way
//! barriers and limited walls included), or a light or darkness source's boundary crossed the way core's source edges stop a
//! ray. Every block check in the module goes through it, a single check being a batch of one.

use crate::raycast::sources::{SourceFilter, spans_through_sources};
use crate::raycast::{EdgeDirectionMode, Query, QueryOptions};
use crate::scene::Scene;

/// When a batch stops before its last ray.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Until {
	EveryRayIsChecked,
	ARayIsBlocked,
	ARayIsNotBlocked,
}

pub struct Batch {
	pub slot: usize,
	pub options: QueryOptions,
	/// whether light and darkness sources' boundaries stop rays too
	pub sources: bool,
	/// the lowest priority of the sources that do
	pub priority: f64,
	pub until: Until,
}

/// t and point of what first stops the ray, or None.
pub fn first_block(scene: &Scene, origin: [f64; 3], destination: [f64; 3], batch: &Batch) -> Option<(f64, [f64; 3])> {
	let options = &batch.options;
	let barrier = Query::begin(scene, origin, destination, options)
		.map(|query| query.run(options))
		// region crossings with nothing restricting this type are not barriers
		.and_then(|hits| hits.into_iter().find(|hit| hit.blocking && hit.barrier.is_some()))
		.map(|hit| (hit.t, hit.point));
	if !batch.sources {
		return barrier;
	}
	// only what is nearer than the barrier that stops the ray matters; at the same t the barrier is first
	let range_end = barrier.map_or(options.t_max, |(t, _)| t);
	let mut first = barrier;
	let mut consider = |t: f64, point: [f64; 3]| {
		if first.is_none_or(|(first_t, _)| t < first_t) {
			first = Some((t, point));
		}
	};
	for span in spans_through_sources(
		scene,
		origin,
		destination,
		SourceFilter::Restricting { type_index: options.type_index, priority: batch.priority },
		options.is_above,
		[options.t_min, range_end],
		options.attenuation_multiplier,
	) {
		// a source's boundary stops the ray going in (NORMAL), coming out (REVERSED) or either way (BOTH), not where the tested range
		// starts or ends inside it
		if options.edge_direction_mode != EdgeDirectionMode::Reversed && !span.starts_inside {
			consider(span.enter_t, span.enter_point);
		}
		if options.edge_direction_mode != EdgeDirectionMode::Normal && !span.ends_inside {
			consider(span.exit_t, span.exit_point);
		}
	}
	first
}
