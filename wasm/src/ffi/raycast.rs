//! scripts/crate/raycast-codec.js writes each query and reads its results.

use super::scene::with_scene;
use super::{with_input, write_output};
use crate::raycast::blocks::{Batch, Until, first_block};
use crate::raycast::shadows::Normal;
use crate::raycast::sources::{SourceFilter, SourceSpan, spans_through_sources};
use crate::raycast::{EdgeDirectionMode, Hit, Query, QueryOptions};
use crate::reader::Reader;

pub const HIT_STRIDE: usize = 18;
pub const BLOCK_STRIDE: usize = 4;

/// The options, laid out as flat f64s: type index, edgeDirectionMode, above (0 / 1), useThreshold, externalRadius, radius (NaN
/// for none), range min, range max, stop, all barriers, containing, walls, regions, tokens, attenuation multiplier, active level
/// count (-1 for every level), then each level index.
fn read_query_options(reader: &mut Reader) -> QueryOptions {
	let type_index = reader.whole_number();
	let edge_direction_mode = EdgeDirectionMode::from_core(reader.value());
	let is_above = reader.flag();
	let use_threshold = reader.flag();
	let external_radius = reader.value();
	let radius = reader.value();
	let t_min = reader.value();
	let t_max = reader.value();
	let stop = reader.flag();
	let all_barriers = reader.flag();
	let containing = reader.flag();
	let walls = reader.flag();
	let regions = reader.flag();
	let tokens = reader.flag();
	let attenuation_multiplier = reader.value();
	let active_levels = reader.optional_indices();
	QueryOptions {
		type_index,
		edge_direction_mode,
		is_above,
		use_threshold,
		external_radius,
		radius,
		t_min,
		t_max,
		stop,
		all_barriers,
		containing,
		walls,
		regions,
		tokens,
		attenuation_multiplier,
		active_levels,
	}
}

fn cast(scene: &crate::scene::Scene, origin: [f64; 3], destination: [f64; 3], options: &QueryOptions) -> Vec<Hit> {
	Query::begin(scene, origin, destination, options).map(|query| query.run(options)).unwrap_or_default()
}

/// Each hit as HIT_STRIDE f64s: kind (0 wall, 1 region, 2 token, 3 attenuation), document, t, x, y, elevation, normal x, y, z,
/// blocking, limited, entering (-1 none, 0, 1), inside (0 no, 1 origin, 2 destination), attenuated, forgiven, surface (-1 none),
/// barrier sense (-1 none), barrier direction (0 both, 1 towards, 2 away).
fn push_hits(output: &mut Vec<f64>, hits: &[Hit]) {
	output.push(hits.len() as f64);
	for hit in hits {
		output.extend_from_slice(&[
			hit.kind as u8 as f64,
			hit.document as f64,
			hit.t,
			hit.point[0],
			hit.point[1],
			hit.point[2],
			hit.normal[0],
			hit.normal[1],
			hit.normal[2],
			hit.blocking as u8 as f64,
			hit.limited as u8 as f64,
			hit.entering.map_or(-1.0, |entering| entering as u8 as f64),
			hit.inside as u8 as f64,
			hit.attenuated as u8 as f64,
			hit.forgiven as u8 as f64,
			hit.surface as f64,
			hit.barrier.map_or(-1.0, |barrier| barrier.sense as f64),
			hit.barrier.map_or(0.0, |barrier| barrier.direction as u8 as f64),
		]);
	}
}

/// Casts rays with the same options (a single ray is a batch of one). The input, laid out as flat f64s: slot, the options (read_query_options), ray count,
/// then each ray: originX, originY, originElevation, destinationX, destinationY, destinationElevation. The output: the ray count,
/// then each ray's hits (push_hits), in order; a scene slot that holds nothing gives every ray none. Returns how many f64s the
/// output holds.
#[unsafe(no_mangle)]
pub extern "C" fn raycast_batch() -> usize {
	with_input(|input| {
		let mut reader = Reader::new(input);
		let slot = reader.whole_number();
		let options = read_query_options(&mut reader);
		let ray_count = reader.count();
		write_output(|output| {
			output.push(ray_count as f64);
			let cast_all = |scene: &crate::scene::Scene, output: &mut Vec<f64>, reader: &mut Reader| {
				for _ in 0..ray_count {
					let ray = reader.array::<6>();
					push_hits(output, &cast(scene, [ray[0], ray[1], ray[2]], [ray[3], ray[4], ray[5]], &options));
				}
			};
			if with_scene(slot, |scene| cast_all(scene, output, &mut reader)).is_none() {
				for _ in 0..ray_count {
					output.push(0.0);
				}
			}
		})
	})
}

/// The batch buffer, laid out as flat f64s: slot, type index, edgeDirectionMode, above (0 / 1), useThreshold, externalRadius,
/// radius (NaN for none), range min, range max, walls, regions, sources, priority, attenuation multiplier, until (0 every ray,
/// 1 a ray is blocked, 2 a ray is not blocked), active level count (-1 for every level) then each level index, ray count, then
/// each ray: originX, originY, originElevation, destinationX, destinationY, destinationElevation.
fn read_batch(reader: &mut Reader) -> Batch {
	let slot = reader.whole_number();
	let type_index = reader.whole_number();
	let edge_direction_mode = EdgeDirectionMode::from_core(reader.value());
	let is_above = reader.flag();
	let use_threshold = reader.flag();
	let external_radius = reader.value();
	let radius = reader.value();
	let (t_min, t_max) = (reader.value(), reader.value());
	let walls = reader.flag();
	let regions = reader.flag();
	let sources = reader.flag();
	let priority = reader.value();
	let attenuation_multiplier = reader.value();
	let until = match reader.whole_number() {
		1 => Until::ARayIsBlocked,
		2 => Until::ARayIsNotBlocked,
		_ => Until::EveryRayIsChecked,
	};
	let active_levels = reader.optional_indices();
	let options = QueryOptions {
		type_index,
		edge_direction_mode,
		is_above,
		use_threshold,
		external_radius,
		radius,
		t_min,
		t_max,
		stop: true,
		all_barriers: true,
		containing: false,
		walls,
		regions,
		tokens: false,
		attenuation_multiplier,
		active_levels,
	};
	Batch { slot, options, sources, priority, until }
}

/// The first block of each ray in the input buffer (read_batch), in order, into the output buffer: BLOCK_STRIDE f64s each, t
/// (NaN when nothing stops it), x, y, elevation. With `until`, it stops after the first ray that is (or is not) blocked; the
/// output holds the rays done. Returns how many f64s the output holds.
#[unsafe(no_mangle)]
pub extern "C" fn raycast_blocks() -> usize {
	with_input(|input| {
		let mut reader = Reader::new(input);
		let batch = read_batch(&mut reader);
		let ray_count = reader.count();
		write_output(|output| {
			with_scene(batch.slot, |scene| {
				for _ in 0..ray_count {
					let ray = reader.array::<6>();
					let block = first_block(scene, [ray[0], ray[1], ray[2]], [ray[3], ray[4], ray[5]], &batch);
					match block {
						Some((t, point)) => output.extend_from_slice(&[t, point[0], point[1], point[2]]),
						None => output.extend_from_slice(&[f64::NAN; BLOCK_STRIDE]),
					}
					let is_done = match batch.until {
						Until::ARayIsBlocked => block.is_some(),
						Until::ARayIsNotBlocked => block.is_none(),
						Until::EveryRayIsChecked => false,
					};
					if is_done {
						break;
					}
				}
			});
		})
	})
}

const NO_NORMAL: [f64; 4] = [0.0, 0.0, 0.0, 0.0];

fn push_normal(output: &mut Vec<f64>, normal: Normal) {
	match normal {
		Some([x, y, z]) => output.extend_from_slice(&[1.0, x, y, z]),
		None => output.extend_from_slice(&NO_NORMAL),
	}
}

struct SourceQueryOptions {
	filter: SourceFilter,
	is_above: bool,
	range: [f64; 2],
	attenuation_multiplier: f64,
}

/// The options, laid out as flat f64s: type index (-1 for every source, else only those restricting it), priority (the lowest
/// of those), above (0 / 1), range min, range max, attenuation multiplier.
fn read_source_query_options(reader: &mut Reader) -> SourceQueryOptions {
	let type_index = reader.value();
	let priority = reader.value();
	let filter = if type_index >= 0.0 { SourceFilter::Restricting { type_index: type_index as usize, priority } } else { SourceFilter::Every };
	let is_above = reader.flag();
	let range = [reader.value(), reader.value()];
	let attenuation_multiplier = reader.value();
	SourceQueryOptions { filter, is_above, range, attenuation_multiplier }
}

fn spans_of(scene: &crate::scene::Scene, origin: [f64; 3], destination: [f64; 3], options: &SourceQueryOptions) -> Vec<SourceSpan> {
	spans_through_sources(scene, origin, destination, options.filter, options.is_above, options.range, options.attenuation_multiplier)
}

/// The spans as a count, then each: volume index, enter t, x, y, elevation, normal (has one (0 / 1), x, y, z), exit t, x, y,
/// elevation, normal, starts inside, ends inside.
fn push_spans(output: &mut Vec<f64>, spans: &[SourceSpan]) {
	output.push(spans.len() as f64);
	for span in spans {
		output.push(span.volume as f64);
		output.push(span.enter_t);
		output.extend_from_slice(&span.enter_point);
		push_normal(output, span.enter_normal);
		output.push(span.exit_t);
		output.extend_from_slice(&span.exit_point);
		push_normal(output, span.exit_normal);
		output.push(span.starts_inside as u8 as f64);
		output.push(span.ends_inside as u8 as f64);
	}
}

/// Spans of rays with the same options (a single ray is a batch of one). The input: slot, the options (read_source_query_options), ray count, then each
/// ray's six coordinates. The output: the ray count, then each ray's spans (push_spans), in order.
#[unsafe(no_mangle)]
pub extern "C" fn raycast_sources_batch() -> usize {
	with_input(|input| {
		let mut reader = Reader::new(input);
		let slot = reader.whole_number();
		let options = read_source_query_options(&mut reader);
		let ray_count = reader.count();
		write_output(|output| {
			output.push(ray_count as f64);
			let cast_all = |scene: &crate::scene::Scene, output: &mut Vec<f64>, reader: &mut Reader| {
				for _ in 0..ray_count {
					let ray = reader.array::<6>();
					push_spans(output, &spans_of(scene, [ray[0], ray[1], ray[2]], [ray[3], ray[4], ray[5]], &options));
				}
			};
			if with_scene(slot, |scene| cast_all(scene, output, &mut reader)).is_none() {
				for _ in 0..ray_count {
					output.push(0.0);
				}
			}
		})
	})
}
