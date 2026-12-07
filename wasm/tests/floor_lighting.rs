//! Golden tests of the floor lighting: small scenes written as the floor input (the layout the floor lighting documents and
//! gather writes), lit, and the lit area and path count checked against the geometry worked out by hand.

use f2e_grid::floors::lit_floors_with_drops;

type Path = Vec<f64>;

const BOX_SIZE: f64 = 1000.0;
const BOX_AREA: f64 = BOX_SIZE * BOX_SIZE;
const PIXELS_PER_UNIT: f64 = 20.0;
const BASE_ELEVATION: f64 = 0.0;
/// Each lit part is grown 0.05 px and snapped to a quarter pixel, which changes the area by a few hundred px² at most.
const AREA_TOLERANCE: f64 = 1000.0;

struct Wall {
	from: [f64; 2],
	to: [f64; 2],
	bottom: f64,
	top: f64,
	is_limited: bool,
	/// how far from the source an attenuated wall lets it through (pixels); infinite when it restricts outright
	reach: f64,
}

impl Wall {
	fn across_the_box_at(x: f64) -> Wall {
		Wall { from: [x, 0.0], to: [x, BOX_SIZE], bottom: f64::NEG_INFINITY, top: f64::INFINITY, is_limited: false, reach: f64::INFINITY }
	}
}

struct FlatBarrier {
	elevation: f64,
	paths: Vec<Path>,
}

/// A roof face that is a floor: the plane z = a + b x + c y (elevation in grid units, x and y in pixels).
struct RoofFace {
	plane: [f64; 3],
	paths: Vec<Path>,
}

/// A source volume restricting the source's type: a sphere (or every height, with an infinite vertical radius) cut to an outline.
struct Occluder {
	center: [f64; 3],
	radius_xy: f64,
	radius_z: f64,
	outline: Path,
}

struct FloorScene {
	source: [f64; 3],
	walls: Vec<Wall>,
	flat_barriers: Vec<FlatBarrier>,
	roof_faces: Vec<RoofFace>,
	occluders: Vec<Occluder>,
	/// a light's or darkness's radius (pixels); infinite for the rest
	sphere_reach: f64,
}

impl FloorScene {
	fn with_source(x: f64, y: f64, elevation: f64) -> FloorScene {
		FloorScene { source: [x, y, elevation], walls: Vec::new(), flat_barriers: Vec::new(), roof_faces: Vec::new(), occluders: Vec::new(), sphere_reach: f64::INFINITY }
	}

	fn encode(&self) -> Vec<f64> {
		let [sx, sy, sz] = self.source;
		let farthest = (sx.max(BOX_SIZE - sx)).hypot(sy.max(BOX_SIZE - sy)) + 1.0;
		let mut input = vec![sx, sy, sz, 0.0, 0.0, BOX_SIZE, BOX_SIZE, farthest, PIXELS_PER_UNIT];
		input.push(self.walls.len() as f64);
		for (document, wall) in self.walls.iter().enumerate() {
			let [ax, ay] = wall.from;
			let [bx, by] = wall.to;
			input.extend_from_slice(&[ax, ay, bx, by, wall.bottom, wall.top, wall.bottom, wall.top, wall.is_limited as u8 as f64, document as f64, wall.reach]);
		}
		input.push(self.flat_barriers.len() as f64);
		for (index, barrier) in self.flat_barriers.iter().enumerate() {
			let document = (self.walls.len() + index) as f64;
			let points = barrier.paths.iter().flat_map(|path| path.as_chunks::<2>().0.iter());
			let (min_x, min_y, max_x, max_y) = points.fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |(min_x, min_y, max_x, max_y), point| {
				(min_x.min(point[0]), min_y.min(point[1]), max_x.max(point[0]), max_y.max(point[1]))
			});
			let not_limited = 0.0;
			let not_sloped = 0.0;
			input.extend_from_slice(&[not_limited, document, f64::INFINITY, not_sloped, 0.0, 0.0, 0.0, barrier.elevation, min_x, min_y, max_x, max_y]);
			push_paths(&mut input, &barrier.paths);
		}
		input.push(BASE_ELEVATION);
		let flat_floor_count = 0.0;
		input.push(flat_floor_count);
		input.push(self.roof_faces.len() as f64);
		for (index, face) in self.roof_faces.iter().enumerate() {
			let document = (self.walls.len() + self.flat_barriers.len() + index) as f64;
			let (is_lit, is_convex_solid) = (1.0, 0.0);
			input.extend_from_slice(&face.plane);
			input.extend_from_slice(&[document, is_lit, is_convex_solid]);
			push_paths(&mut input, &face.paths);
		}
		input.push(self.occluders.len() as f64);
		for occluder in &self.occluders {
			input.extend_from_slice(&occluder.center);
			input.extend_from_slice(&[occluder.radius_xy, occluder.radius_z]);
			push_paths(&mut input, std::slice::from_ref(&occluder.outline));
			let column_count = 0.0;
			input.push(column_count);
		}
		input.push(self.sphere_reach);
		input
	}

	fn lit(&self) -> Vec<Path> {
		lit_floors_with_drops(&self.encode()).0
	}
}

fn push_paths(input: &mut Vec<f64>, paths: &[Path]) {
	input.push(paths.len() as f64);
	for path in paths {
		input.push((path.len() / 2) as f64);
		input.extend_from_slice(path);
	}
}

fn rectangle(min_x: f64, min_y: f64, max_x: f64, max_y: f64) -> Path {
	vec![min_x, min_y, max_x, min_y, max_x, max_y, min_x, max_y]
}

/// Outlines count positively and holes negatively, so this is the lit area itself.
fn total_signed_area(paths: &[Path]) -> f64 {
	paths
		.iter()
		.map(|path| {
			let count = path.len();
			(0..count).step_by(2).map(|index| path[index] * path[(index + 3) % count] - path[(index + 2) % count] * path[index + 1]).sum::<f64>() / 2.0
		})
		.sum()
}

fn assert_lit(lit: &[Path], expected_area: f64, expected_path_count: usize) {
	let area = total_signed_area(lit);
	assert!((area - expected_area).abs() <= AREA_TOLERANCE, "lit area {area:.1}, expected {expected_area:.1}");
	assert_eq!(lit.len(), expected_path_count, "lit paths");
}

#[test]
fn with_nothing_in_the_way_the_whole_box_is_lit() {
	assert_lit(&FloorScene::with_source(500.0, 500.0, 10.0).lit(), BOX_AREA, 1);
}

#[test]
fn a_wall_without_ends_hides_everything_behind_it() {
	let mut scene = FloorScene::with_source(200.0, 500.0, 5.0);
	scene.walls.push(Wall::across_the_box_at(500.0));
	assert_lit(&scene.lit(), 500.0 * BOX_SIZE, 1);
}

#[test]
fn a_low_wall_shades_the_floor_only_as_far_as_rays_over_its_top_come_down() {
	// a ray from 5 over a top of 2 at 300 px from the source reaches the floor at 300 × 5 / (5 − 2) = 500 px: x = 700
	let mut scene = FloorScene::with_source(200.0, 500.0, 5.0);
	scene.walls.push(Wall { top: 2.0, ..Wall::across_the_box_at(500.0) });
	assert_lit(&scene.lit(), BOX_AREA - 200.0 * BOX_SIZE, 2);
}

#[test]
fn a_flat_barrier_below_the_source_casts_its_shape_scaled_from_the_source() {
	// halfway down, its 100 px square shades a 200 px square: an outline with a hole
	let mut scene = FloorScene::with_source(500.0, 500.0, 5.0);
	scene.flat_barriers.push(FlatBarrier { elevation: 2.5, paths: vec![rectangle(450.0, 450.0, 550.0, 550.0)] });
	assert_lit(&scene.lit(), BOX_AREA - 200.0 * 200.0, 2);
}

#[test]
fn light_passes_one_limited_wall_but_not_two() {
	let mut scene = FloorScene::with_source(200.0, 500.0, 5.0);
	for x in [400.0, 600.0] {
		scene.walls.push(Wall { is_limited: true, ..Wall::across_the_box_at(x) });
	}
	assert_lit(&scene.lit(), 600.0 * BOX_SIZE, 1);
}

#[test]
fn an_attenuated_wall_lets_light_through_within_its_reach() {
	// past the wall, the floor within 400 px of the source (in 3D, 100 px above the floor): a circle of radius √(400² − 100²)
	// beyond a chord 300 px from its center
	let mut scene = FloorScene::with_source(200.0, 500.0, 5.0);
	scene.walls.push(Wall { reach: 400.0, ..Wall::across_the_box_at(500.0) });
	let radius = (400.0f64 * 400.0 - 100.0 * 100.0).sqrt();
	let chord_distance = 300.0f64;
	let segment_area = radius * radius * (chord_distance / radius).acos() - chord_distance * (radius * radius - chord_distance * chord_distance).sqrt();
	assert_lit(&scene.lit(), 500.0 * BOX_SIZE + segment_area, 1);
}

#[test]
fn a_ramp_behind_a_wall_is_lit_where_it_rises_into_the_light() {
	// The ramp rises from 0 at x = 600 to 4 at x = 800. Over the wall's top (6, at 300 px from a source at 10), rays reach the
	// base floor at x = 200 + 300 × 10 / 4 = 950, and the ramp where (10 − h) × 300 / (x − 200) = 4 with h = 0.02 x − 12: x = 740.
	let mut scene = FloorScene::with_source(200.0, 500.0, 10.0);
	scene.walls.push(Wall { top: 6.0, ..Wall::across_the_box_at(500.0) });
	scene.roof_faces.push(RoofFace { plane: [-12.0, 0.02, 0.0], paths: vec![rectangle(600.0, 400.0, 800.0, 600.0)] });
	let base_floor_lit = 500.0 * BOX_SIZE + 50.0 * BOX_SIZE;
	let ramp_lit = 60.0 * 200.0;
	assert_lit(&scene.lit(), base_floor_lit + ramp_lit, 3);
}

fn arc(center_x: f64, center_y: f64, radius: f64, from_degrees: f64, to_degrees: f64, steps: usize) -> Path {
	(0..=steps)
		.flat_map(|step| {
			let angle = (from_degrees + (to_degrees - from_degrees) * step as f64 / steps as f64).to_radians();
			[center_x + radius * angle.cos(), center_y + radius * angle.sin()]
		})
		.collect()
}

fn assert_lit_within(lit: &[Path], expected_area: f64, tolerance: f64, expected_path_count: usize) {
	let area = total_signed_area(lit);
	assert!((area - expected_area).abs() <= tolerance, "lit area {area:.1}, expected {expected_area:.1}");
	assert_eq!(lit.len(), expected_path_count, "lit paths");
}

// A sphere 60 px across its radius, 100 px below the source (elevation 10, 200 px, over the floor at 0): the tangent cone has
// sin = 60 / 100, so tan = 0.75, and its shadow on the floor is a disc of radius 200 × 0.75 = 150 px.
#[test]
fn a_darkness_sphere_below_the_source_shades_a_disc_of_the_floor() {
	let mut scene = FloorScene::with_source(500.0, 500.0, 10.0);
	let mut outline = arc(500.0, 500.0, 60.0, 0.0, 360.0, 64);
	outline.truncate(outline.len() - 2);
	scene.occluders.push(Occluder { center: [500.0, 500.0, 5.0], radius_xy: 60.0, radius_z: 3.0, outline });
	let shadow = std::f64::consts::PI * 150.0 * 150.0;
	assert_lit_within(&scene.lit(), BOX_AREA - shadow, 0.02 * shadow, 2);
}

// The same sphere cut along a line through its centre: half of the disc.
#[test]
fn a_darkness_sphere_cut_in_half_shades_half_the_disc() {
	let mut scene = FloorScene::with_source(500.0, 500.0, 10.0);
	scene.occluders.push(Occluder { center: [500.0, 500.0, 5.0], radius_xy: 60.0, radius_z: 3.0, outline: arc(500.0, 500.0, 60.0, -90.0, 90.0, 32) });
	let shadow = std::f64::consts::PI * 150.0 * 150.0 / 2.0;
	assert_lit_within(&scene.lit(), BOX_AREA - shadow, 0.02 * shadow, 2);
}

// Unbounded darkness over a square from x 650 to 750 and y 450 to 550, seen from (500, 500): at every height it hides what is
// behind the square in plan, the square's near corners bounding it: from x 650 (100 across) to the box's edge at x 1000, where it
// is 100 × 500 / 150 = 333.3 across.
#[test]
fn an_unbounded_darkness_hides_what_is_behind_it_in_plan() {
	let mut scene = FloorScene::with_source(500.0, 500.0, 10.0);
	scene.occluders.push(Occluder { center: [700.0, 500.0, 0.0], radius_xy: f64::INFINITY, radius_z: f64::INFINITY, outline: rectangle(650.0, 450.0, 750.0, 550.0) });
	let shadow = 350.0 * (100.0 + 1000.0 / 3.0) / 2.0;
	assert_lit_within(&scene.lit(), BOX_AREA - shadow, AREA_TOLERANCE, 1);
}

// Darkness the source looks past (beside the shadow cone, not between it and the floor) shades nothing.
#[test]
fn a_darkness_sphere_above_the_source_shades_nothing() {
	let mut scene = FloorScene::with_source(500.0, 500.0, 10.0);
	let mut outline = arc(500.0, 500.0, 60.0, 0.0, 360.0, 64);
	outline.truncate(outline.len() - 2);
	scene.occluders.push(Occluder { center: [500.0, 500.0, 20.0], radius_xy: 60.0, radius_z: 3.0, outline });
	assert_lit(&scene.lit(), BOX_AREA, 1);
}

// A light 200 px above the floor (elevation 10) with a 300 px radius reaches the floor within its sphere: a disc of radius
// √(300² − 200²) ≈ 223.6 px.
#[test]
fn a_light_casts_onto_the_floor_only_within_its_sphere() {
	let mut scene = FloorScene::with_source(500.0, 500.0, 10.0);
	scene.sphere_reach = 300.0;
	let disc = std::f64::consts::PI * (300.0_f64.powi(2) - 200.0_f64.powi(2));
	assert_lit_within(&scene.lit(), disc, 0.01 * disc, 1);
}

// Higher above the floor than its radius, it casts nothing on it.
#[test]
fn a_light_higher_than_its_radius_casts_nothing_on_the_floor() {
	let mut scene = FloorScene::with_source(500.0, 500.0, 20.0);
	scene.sphere_reach = 300.0;
	assert_lit(&scene.lit(), 0.0, 0);
}
