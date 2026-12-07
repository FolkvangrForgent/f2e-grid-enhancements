use super::with_input;
use crate::geometry::Plane;
use crate::reader::Reader;
use crate::scene::bvh::Bvh;
use crate::scene::*;
use std::cell::{Cell, RefCell};

fn read_senses(reader: &mut Reader) -> [u8; TYPE_COUNT] {
	let mut senses = [0; TYPE_COUNT];
	for sense in &mut senses {
		*sense = reader.value() as u8;
	}
	senses
}

fn read_plane(reader: &mut Reader) -> Plane {
	Plane { a: reader.value(), b: reader.value(), c: reader.value() }
}

fn read_barrier_indices(reader: &mut Reader) -> Vec<usize> {
	reader.indices().into_iter().map(|index| index as usize).collect()
}

fn read_roof_index(reader: &mut Reader) -> Option<usize> {
	let index = reader.index();
	(index >= 0).then_some(index as usize)
}

/// The static part, laid out as flat f64s (scripts/crate/scene-upload.js writes it):
/// - pixels per grid unit, level count
/// - roof count, then each: lowest (0 / 1), floor, planes (count, then a, b, c each), pieces (count, then each: a, b, c, bounds
///   minX, minY, maxX, maxY, edges (count, then the f64s), paths)
/// - barrier count, then each: behavior, senses ×5, thresholds ×5, attenuation, direction (0 both, 1 in, 2 out)
/// - primitive count, then each: kind (0 wall, 1 region side, 2 region face), mask, box ×6, then
///   - wall: document, door, open, senses ×5, limited types, level indexes (count, then each), elevation ranges (count, then
///     level index, bottom, top each), startX, startY, endX, endY, normalX, normalY, edge direction, thresholds ×5, attenuation
///   - side: document, bottom, top, top inclusive, level indexes, barrier indices (count, then each), roof (-1 none), edges
///   - face: document, elevation, top (0 / 1), bottom, top, top inclusive, level indexes, surfaces (count, then types and
///     behavior each), barrier indices, sloped (0 / 1), a, b, c, shown, convex solid, edges, paths
/// - region volume count, then each: document, box ×6, bottom, top, top inclusive, level indexes, roof, edges
/// - region area count, then each: document, paths
///
/// False when the buffer is not laid out so.
fn upload_static(scene: &mut Scene, data: &[f64]) -> bool {
	let mut reader = Reader::new(data);
	scene.pixels_per_unit = reader.value();
	scene.level_count = reader.whole_number();
	let roof_count = reader.count();
	scene.roofs = (0..roof_count)
		.map(|_| {
			let is_lowest = reader.flag();
			let floor = reader.value();
			let plane_count = reader.count();
			let planes = (0..plane_count).map(|_| read_plane(&mut reader)).collect();
			let piece_count = reader.count();
			let pieces = (0..piece_count)
				.map(|_| {
					let plane = read_plane(&mut reader);
					let bounds = reader.array::<4>();
					let edges = reader.list();
					let paths = reader.paths();
					RoofPiece { plane, bounds, edges, paths }
				})
				.collect();
			Roof { is_lowest, floor, planes, pieces, last_piece: Cell::new(0) }
		})
		.collect();
	let barrier_count = reader.count();
	scene.barriers = (0..barrier_count)
		.map(|_| {
			let behavior = reader.index();
			let senses = read_senses(&mut reader);
			let thresholds = reader.array::<TYPE_COUNT>();
			let attenuation = reader.flag();
			let direction = match reader.whole_number() {
				1 => BarrierDirection::In,
				2 => BarrierDirection::Out,
				_ => BarrierDirection::Both,
			};
			Barrier { behavior, senses, thresholds, attenuation, direction }
		})
		.collect();
	let primitive_count = reader.count();
	let mut statics = Vec::with_capacity(primitive_count);
	let mut boxes = Vec::with_capacity(primitive_count * 6);
	let mut masks = Vec::with_capacity(primitive_count);
	for _ in 0..primitive_count {
		let kind = reader.whole_number();
		masks.push(reader.value() as u8);
		boxes.extend_from_slice(&reader.array::<6>());
		statics.push(match kind {
			0 => {
				let document = reader.index();
				let is_door = reader.flag();
				let is_open = reader.flag();
				let senses = read_senses(&mut reader);
				let limited_types = reader.value() as u8;
				let level_indexes = reader.indices();
				let range_count = reader.count();
				let elevation_ranges = (0..range_count).map(|_| ElevationRange { level_index: reader.index(), bottom: reader.value(), top: reader.value() }).collect();
				let start = [reader.value(), reader.value()];
				let end = [reader.value(), reader.value()];
				let normal = [reader.value(), reader.value()];
				let edge_direction = reader.value() as u8;
				let thresholds = reader.array::<TYPE_COUNT>();
				let attenuation = reader.flag();
				Primitive::Wall(Wall { document, is_door, is_open, senses, limited_types, level_indexes, elevation_ranges, start, end, normal, edge_direction, thresholds, attenuation })
			}
			1 => {
				let document = reader.index();
				let bottom = reader.value();
				let top = reader.value();
				let top_inclusive = reader.flag();
				let level_indexes = reader.indices();
				let barriers = read_barrier_indices(&mut reader);
				let roof = read_roof_index(&mut reader);
				let edges = reader.list();
				Primitive::Side(RegionSide { document, bottom, top, top_inclusive, level_indexes, barriers, roof, edges })
			}
			_ => {
				let document = reader.index();
				let elevation = reader.value();
				let is_top = reader.flag();
				let bottom = reader.value();
				let top = reader.value();
				let top_inclusive = reader.flag();
				let level_indexes = reader.indices();
				let surface_count = reader.count();
				let surfaces = (0..surface_count).map(|_| Surface { types: reader.value() as u8, behavior: reader.index() }).collect();
				let barriers = read_barrier_indices(&mut reader);
				let sloped = reader.flag();
				let plane = read_plane(&mut reader);
				let is_shown = reader.flag();
				let is_convex_solid = reader.flag();
				let edges = reader.list();
				let paths = reader.paths();
				Primitive::Face(RegionFace {
					document,
					elevation,
					is_top,
					bottom,
					top,
					top_inclusive,
					level_indexes,
					surfaces,
					barriers,
					plane: sloped.then_some(plane),
					is_shown,
					is_convex_solid,
					edges,
					paths,
				})
			}
		});
	}
	scene.static_bvh = Bvh::new(boxes, &masks, scene.pixels_per_unit);
	scene.statics = statics;
	let volume_count = reader.count();
	let mut volume_boxes = Vec::with_capacity(volume_count * 6);
	scene.volumes = (0..volume_count)
		.map(|_| {
			let document = reader.index();
			let bounds = reader.array::<6>();
			volume_boxes.extend_from_slice(&bounds);
			let bottom = reader.value();
			let top = reader.value();
			let top_inclusive = reader.flag();
			let level_indexes = reader.indices();
			let roof = read_roof_index(&mut reader);
			let edges = reader.list();
			RegionVolume { document, bounds, bottom, top, top_inclusive, level_indexes, roof, edges }
		})
		.collect();
	scene.volume_bvh = Bvh::new(volume_boxes, &vec![UNIFORM_MASK; volume_count], scene.pixels_per_unit);
	let area_count = reader.count();
	scene.set_region_areas((0..area_count).map(|_| (reader.index(), reader.paths())).collect());
	scene.static_generation = scene.static_generation.wrapping_add(1);
	reader.is_exactly_read()
}

/// Tokens, laid out as: count, then each: document, level index (-1 unknown), box ×6, bottom, top, ellipsoid (0 / 1), then
/// centerX, centerY, centerZ, radiusX, radiusY, radiusZ for an ellipsoid or the footprint's edges for a prism.
fn upload_tokens(scene: &mut Scene, data: &[f64]) -> bool {
	let mut reader = Reader::new(data);
	let count = reader.count();
	let mut boxes = Vec::with_capacity(count * 6);
	scene.tokens = (0..count)
		.map(|_| {
			let document = reader.index();
			let level_index = reader.index();
			boxes.extend_from_slice(&reader.array::<6>());
			let bottom = reader.value();
			let top = reader.value();
			let (ellipsoid, edges) = if reader.flag() {
				let values = reader.array::<6>();
				(Some(Ellipsoid { center: [values[0], values[1], values[2]], radius: [values[3], values[4], values[5]] }), Vec::new())
			} else {
				(None, reader.list())
			};
			Token { document, level_index, bottom, top, ellipsoid, edges }
		})
		.collect();
	scene.token_bvh = Bvh::new(boxes, &vec![UNIFORM_MASK; count], scene.pixels_per_unit);
	reader.is_exactly_read()
}

/// Source volumes, laid out as: count, then each: types mask, own type index, priority, reach (0 unbounded, 1 sphere, 2 cylinder),
/// walls (0 / 1),
/// centerX, centerY, centerZ, radiusXY, radiusZ, bounds minX, minY, maxX, maxY, edges, occluders (count, then each: bounds
/// ×4, edges), columns (count, then each: half height, path).
fn upload_sources(scene: &mut Scene, data: &[f64]) -> bool {
	let mut reader = Reader::new(data);
	let count = reader.count();
	let sources = (0..count)
		.map(|_| {
			let types = reader.value() as u8;
			let own_type = reader.whole_number();
			let priority = reader.value();
			let reach = match reader.whole_number() {
				1 => SourceReach::Sphere,
				2 => SourceReach::Cylinder,
				_ => SourceReach::Unbounded,
			};
			let walls = reader.flag();
			let center = [reader.value(), reader.value(), reader.value()];
			let radius_xy = reader.value();
			let radius_z = reader.value();
			let bounds = reader.array::<4>();
			let edges = reader.list();
			let occluder_count = reader.count();
			let occluders = (0..occluder_count).map(|_| Occluder { bounds: reader.array::<4>(), edges: reader.list() }).collect();
			let column_count = reader.count();
			let columns = (0..column_count)
				.filter_map(|_| {
					let half_height = reader.value();
					Column::new(&reader.list(), half_height)
				})
				.collect();
			SourceVolume { types, own_type, priority, reach, walls, edge_index: edge_index(&edges), center, radius_xy, radius_z, bounds, edges, occluders, columns }
		})
		.collect();
	scene.set_sources(sources);
	reader.is_exactly_read()
}

thread_local! {
	static SCENES: RefCell<Vec<Option<Scene>>> = const { RefCell::new(Vec::new()) };
}

pub fn with_scene<T>(slot: usize, run: impl FnOnce(&Scene) -> T) -> Option<T> {
	SCENES.with(|scenes| scenes.borrow().get(slot).and_then(Option::as_ref).map(run))
}

fn with_scene_mut<T>(slot: usize, run: impl FnOnce(&mut Scene) -> T) -> Option<T> {
	SCENES.with(|scenes| scenes.borrow_mut().get_mut(slot).and_then(Option::as_mut).map(run))
}

/// A new, empty scene; returns its slot.
#[unsafe(no_mangle)]
pub extern "C" fn scene_create() -> usize {
	SCENES.with(|scenes| {
		let mut scenes = scenes.borrow_mut();
		if let Some(free) = scenes.iter().position(Option::is_none) {
			scenes[free] = Some(Scene::default());
			return free;
		}
		scenes.push(Some(Scene::default()));
		scenes.len() - 1
	})
}

#[unsafe(no_mangle)]
pub extern "C" fn scene_free(slot: usize) {
	SCENES.with(|scenes| {
		if let Some(entry) = scenes.borrow_mut().get_mut(slot) {
			*entry = None;
		}
	});
}

/// The static part from the input buffer (upload_static); false when it was not laid out as the crate reads it, or the slot
/// holds no scene.
#[unsafe(no_mangle)]
pub extern "C" fn scene_upload_static(slot: usize) -> bool {
	with_input(|data| with_scene_mut(slot, |scene| upload_static(scene, data))).unwrap_or(false)
}

/// The tokens from the input buffer (upload_tokens), as scene_upload_static.
#[unsafe(no_mangle)]
pub extern "C" fn scene_upload_tokens(slot: usize) -> bool {
	with_input(|data| with_scene_mut(slot, |scene| upload_tokens(scene, data))).unwrap_or(false)
}

/// The source volumes from the input buffer (upload_sources), as scene_upload_static.
#[unsafe(no_mangle)]
pub extern "C" fn scene_upload_sources(slot: usize) -> bool {
	with_input(|data| with_scene_mut(slot, |scene| upload_sources(scene, data))).unwrap_or(false)
}

/// A door wall's state, by its primitive's index in the static upload.
#[unsafe(no_mangle)]
pub extern "C" fn scene_set_door_open(slot: usize, primitive: usize, is_open: bool) {
	with_scene_mut(slot, |scene| {
		if let Some(Primitive::Wall(wall)) = scene.statics.get_mut(primitive) {
			wall.is_open = is_open;
		}
	});
}
