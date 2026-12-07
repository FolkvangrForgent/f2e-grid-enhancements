# API

```js
const api = game.modules.get('f2e-grid-enhancements').api;
```

## `raycastReady`

A promise that resolves to `true` once the raycasts can be called, or to `false` if the WebAssembly raycast failed to
load. The raycasts throw until it resolves `true`, and keep throwing after `false`. The canvas waits for it before it is made,
so with the canvas on it has resolved by Foundry's `ready` hook; await it anyway before the first raycast.

```js
if (await api.raycastReady) api.raycastBarriers(scene, origin, destination, {edgeRestrictionType: 'sight'});
```

## Hook `f2eGridEnhancements.ready`

Called once, after Foundry's `ready` hook, when `raycastReady` has resolved. It is given the API and whether the raycast
loaded (the value `raycastReady` resolved to). Register for it in `init` or `setup`; a module that starts later can await
`raycastReady` instead.

```js
Hooks.once('f2eGridEnhancements.ready', (api, isRaycastLoaded) => {
	if (isRaycastLoaded) api.raycastBarriers(scene, origin, destination, {edgeRestrictionType: 'sight'});
});
```

## `raycastBarriers(scene, origin, destination, [options])`

A 3D raycast over barriers only: walls, core Define Surface behaviors and this module's Define Barrier behaviors. It
returns every barrier crossing from `origin` to `destination` that restricts the requested type, whether or not it
blocks this ray, with the final answer in `blocked`. Results are sorted from nearest to furthest; with the `stop` option
they end at the first blocked hit.

```js
const hits = api.raycastBarriers(scene, origin, destination, {edgeRestrictionType: 'sight', stop: true});
const isBlocked = hits.some(hit => hit.blocked);
```

### Parameters

| Parameter     | Type            | Description            |
| ------------- | --------------- | ---------------------- |
| `scene`       | `Scene`         | Scene to raycast       |
| `origin`      | `ElevatedPoint` | Origin of the ray      |
| `destination` | `ElevatedPoint` | Destination of the ray |
| `options`     | `object`        | Optional settings      |

### Options

Unknown options are ignored. A missing `origin` or `destination` elevation, or an unknown `edgeRestrictionType`, throws a `TypeError`.

| Option                | Type                           | Default    | Description                                                                                       |
| --------------------- | ------------------------------ | ---------- | ------------------------------------------------------------------------------------------------- |
| `edgeRestrictionType` | `CONST.EDGE_RESTRICTION_TYPES` | `'move'`   | Restriction type; decides which barriers are hits and which have `blocked: true`                  |
| `edgeDirectionMode`   | `CONST.EDGE_DIRECTION_MODES`   | `NORMAL`   | Which way one-way barriers block: `NORMAL` as core does, `REVERSED` the other way, `BOTH` either way |
| `elevationBias`       | `'above' \| 'below'`           | `'above'`  | Which side of anything exactly at the ray's elevation the ray is on. Same for both directions     |
| `stop`                | `boolean`                      | `false`    | Stop at the first blocked hit (after letting through the first limited crossing)                  |
| `useThreshold`        | `boolean`                      | `true`     | Apply proximity / reverse proximity thresholds; `false` makes those barriers block normally       |
| `externalRadius`      | `number`                       | `0`        | Source external radius in pixels, for proximity thresholds                                        |
| `radius`              | `number`                       | ray length | How far the source reaches in pixels, for attenuating thresholds                                  |
| `activeLevels`        | `Iterable<string>`             | all        | Levels the ray is on; walls and regions on other levels are ignored (those on no level always count) |
| `range.min`           | `number`                       | `0`        | Start of the tested part of the segment: `0` to `1`                                               |
| `range.max`           | `number`                       | `1`        | End of the tested part of the segment: `0` to `1`                                                 |
| `hits.walls`          | `boolean`                      | `true`     | Include walls                                                                                     |
| `hits.regions`        | `boolean`                      | `true`     | Include region surfaces and barriers                                                              |

### Returns

`BarrierHit[]`, nearest first.

Every call casts the ray afresh and returns new objects, which the caller may change.

#### `BarrierHit`

| Property            | Type                       | Description                                                                         |
| ------------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| `t`                 | `number`                   | Position along the whole segment: `0` to `1`                                        |
| `point`             | `ElevatedPoint`            | Where the crossing is                                                               |
| `normal`            | `{x, y, z}`                | Unit normal facing the ray's origin, in pixel space (elevation scaled by the grid)  |
| `blocked`           | `boolean`                  | Whether this hit stops the ray, with one-way, limited, threshold and attenuation rules applied |
| `document`          | `WallDocument \| RegionDocument` | The wall or region crossed                                                   |
| `barrier`           | `object`                   | The barrier that decided the hit                                                    |
| `barrier.sense`     | `CONST.EDGE_SENSE_TYPES`   | Its sense for the requested type: `LIMITED`, `NORMAL`, `PROXIMITY` or `DISTANCE` (reverse proximity). Core surfaces are `NORMAL` |
| `barrier.direction` | `'both' \| 'towards' \| 'away'` | `'both'` for a two-way barrier. For a one-way barrier, `'towards'` when the ray crosses it the way it restricts (as core decides it, edgeDirectionMode `NORMAL`) and `'away'` when it crosses the way it lets through; `edgeDirectionMode` decides `blocked`, not this |

Which barrier decides a hit, when a region crossing has several: the first that blocks, else the first that limits, else
the nearest attenuating one, else the first the ray passes without effect.

#### What each crossing returns

| Crossing                                                         | Hits                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Normal barrier                                                   | One, `blocked: true`                                                                      |
| Limited barrier                                                  | One. The first limited crossing has `blocked: false`, later ones `blocked: true`. Limited walls joined at the point the ray passes (a window drawn as two segments) count as one crossing |
| One-way barrier crossed the way it lets through                  | One, `blocked: false`                                                                     |
| Proximity / reverse proximity barrier that lets the ray through  | One, `blocked: false`                                                                     |
| Proximity / reverse proximity barrier that does not              | One, `blocked: true`                                                                      |
| Proximity / reverse proximity barrier that attenuates the ray    | Two: the crossing, `blocked: false`, then where the ray runs out, `blocked: true`, with the same `document` and `barrier`. The ray runs out on a sphere around its origin, so this hit's `normal` points back along the ray. If the reach does not get past the barrier, one hit, `blocked: true` |

Open doors, barriers with no sense for the requested type, and crossings outside a barrier's height range are not hits.
#### Define Barrier

Regions can also have this module's `Define Barrier` behavior: barriers at the region's bottom, top and/or sides
with a wall's options for each restriction type (none, limited, normal, proximity, reverse proximity, thresholds and
attenuation, darkness following light) and a one-way direction (into or out of the region, reversed by
`edgeDirectionMode`). This raycast always uses these barriers. With `Enhanced Perception Mode` off or in `2D` mode they are
also handed to core: sides as wall edges and tops/bottoms as surfaces (see the README's Barriers section).

A `Define Barrier` can also give its region a roof (`system.roof`): its top shaped as a `manual` or an `auto` roof (`shape`,
or `none`).

- `auto` has a face rising from every edge of the region's outline (its straight skeleton): a pyramid on a square or hexagon,
  hipped ends on a rectangle, valleys where the outline turns in (an L, a cross, a group of hex cells), a cone on a circle;
  a hole gets eaves of its own, the roof falling to it as to the outside (a courtyard). Each ridge end is a hip with a gable below (`lowerGable`, up from the eaves: a vertical gable end) and
  above (`upperGable`, down from the ridge: set back on the hip), each a share of the end's depth in percent, the hip what is
  left between them: both 0 a hip, together 100 or more a gable (a gable on a rectangle, crossing gables on an L, T or
  cross), only lower a jerkinhead, only upper a Dutch gable.
- `manual` has a straight ridge along `direction` (degrees clockwise from east), at `ridge` percent across the box around the
  outline (0 its left side facing the direction, 100 its right), with a face rising to it from each side: a gable at 50, a
  shed at 0 or 100, a saltbox between. `ridgeCount` repeats that across the box: a sawtooth, or a row of gables.

Either rises straight from its eaves at `pitch` (degrees). Vertical steps inside the outline (between teeth, a Dutch gable's set-back wall) are steep faces a pixel
or less wide. The roof's lowest eaves sit at the region's bottom, which it needs; it rises from there, flattened to fit when
the region's top is lower than its ridge (the top can be unbounded). The roof counts for every raycast, its volume (`raycastRegions`) and sides too, and any
core surfaces on its top, so a level ray can cross it; such a hit's `normal` is its face's, not straight up. The bottom stays
flat. When several of a region's barriers give a roof, the first enabled one counts. Roofed tops are not handed to core, whose
surfaces are flat.

#### Thresholds

Proximity and reverse proximity barriers (see the README's Barriers section) follow core's rules in 3D. Each is measured
from the ray's origin to the nearest point of what is crossed: a wall's height range, a region face, or a region side. With attenuation, a ray let
through reaches past it by core's attenuated amount (less the nearer the origin is to the threshold distance, never beyond
`radius`), measured as a distance from the origin, so it runs out on a sphere; it is blocked at the crossing when that
reach does not get past it. Crossing several, the ray runs out at the nearest reach.

## `raycastRegions(scene, origin, destination, [options])`

Where a 3D ray is inside regions. It blocks nothing; region surfaces and barriers are in `raycastBarriers`. It returns one
span per stretch of the ray inside a region, sorted by entry, nearest first. `raycastTokens` (below) takes the same options
and returns the same spans for tokens.

```js
// regions the ray passes through, and where
for (const {document, enter, exit} of api.raycastRegions(scene, origin, destination)) console.log(document.name, enter.t, exit.t);
```

### Parameters

| Parameter     | Type            | Description            |
| ------------- | --------------- | ---------------------- |
| `scene`       | `Scene`         | Scene to raycast       |
| `origin`      | `ElevatedPoint` | Origin of the ray      |
| `destination` | `ElevatedPoint` | Destination of the ray |
| `options`     | `object`        | Optional settings      |

### Options

Unknown options are ignored. A missing `origin` or `destination` elevation throws a `TypeError`.

| Option          | Type                                     | Default   | Raycast | Description                                                                                   |
| --------------- | ---------------------------------------- | --------- | ------- | --------------------------------------------------------------------------------------------- |
| `elevationBias` | `'above' \| 'below'`                     | `'above'` | Both    | Which side of anything exactly at the ray's elevation the ray is on. Same for both directions |
| `range.min`     | `number`                                 | `0`       | Both    | Start of the tested part of the segment: `0` to `1`                                           |
| `range.max`     | `number`                                 | `1`       | Both    | End of the tested part of the segment: `0` to `1`                                             |
| `activeLevels`  | `Iterable<string>`                       | all       | Both    | Levels the ray is on; regions and tokens on other levels are ignored (those on no level always count) |

### Returns

`Span[]`, nearest entry first.

Every call casts the ray afresh and returns new objects, which the caller may change.

#### `Span`

| Property       | Type                               | Description                                                                         |
| -------------- | ---------------------------------- | ----------------------------------------------------------------------------------- |
| `document`     | `RegionDocument \| TokenDocument`  | The region or token                                                                 |
| `enter`        | `SpanEnd`                          | Where the ray goes in, or the start of the tested range when it starts inside       |
| `exit`         | `SpanEnd`                          | Where the ray comes out, or the end of the tested range when it ends inside         |
| `startsInside` | `boolean`                          | The start of the tested range (`range.min`) is inside                               |
| `endsInside`   | `boolean`                          | The end of the tested range (`range.max`) is inside                                 |

#### `SpanEnd`

| Property | Type              | Description                                                                                 |
| -------- | ----------------- | ------------------------------------------------------------------------------------------- |
| `t`      | `number`          | Position along the whole segment: `0` to `1`                                                |
| `point`  | `ElevatedPoint`   | Where it is                                                                                 |
| `normal` | `{x, y, z} \| null` | Unit normal of the surface crossed, facing the ray's origin, in pixel space; `null` at an end of the tested range inside the volume |

A region or token can have several spans: the ray can leave and re-enter a region with holes or an uneven outline, or a
token with an uneven footprint. A region's overlapping or touching parts (such as one region on several levels) are one
span while any of them holds the ray. A flat region (bottom equal to top) has no inside: crossing it is a span whose
`enter` and `exit` are the same point. A ray only touching a token's ellipsoid is a span whose ends meet.

## `raycastTokens(scene, origin, destination, [options])`

Where a 3D ray is inside tokens. Tokens block nothing here: this is for cover, line of effect, or who stands between two
points. It takes `raycastRegions`' [options](#options-1) and returns its [`Span`](#span) objects, one per stretch of the
ray inside a token, nearest entry first, with `document` a `TokenDocument`.

```js
// tokens between an attacker and a target, for cover
const between = api.raycastTokens(scene, attackerCenter, targetCenter).filter(({document}) => document !== attacker.document && document !== target.document);
// is anyone standing in the first half of the line?
const blockedEarly = api.raycastTokens(scene, origin, destination, {range: {max: 0.5}}).length > 0;
```

### How a token is shaped

| | Square and hex grids | Gridless |
| --- | --- | --- |
| Footprint | The grid spaces it occupies (core's for its size and shape), as one outline | An ellipse for the ellipse shapes, otherwise a rectangle, width × height spaces from its position |
| Solid | A prism over the footprint | An ellipsoid filling the box for an ellipse, a prism for a rectangle |
| Bottom | Its elevation, rounded down to the grid's elevation layer (a multiple of the grid distance) | Its elevation |
| Top | Bottom + depth × grid distance | Bottom + depth × grid distance |

- Width, height and depth count in spaces. On square and hex grids they are rounded to whole spaces, with anything below
  0.75 counting as half a space; on gridless scenes they are used as they are, but never below half a space.
- A prism's top is not inside it: a ray exactly at a token's top elevation passes over it with `elevationBias` `'above'`
  and is inside it with `'below'`.
- A token with no height (depth 0) is left out.

### Which tokens

- Every token on the scene, hidden ones included: filter by `document` (for example `document.hidden`) when they should not
  count.
- Each token is on its own level. With `activeLevels`, tokens on other levels are left out; a token on a level the scene
  does not have counts on every level.
- Tokens are where their documents are: a moving token counts where its move ends, not where its animation shows it. The
  scene's tokens are uploaded again on the first raycast after any token moves or changes size, shape or level.

## `raycastSources(scene, origin, destination, [options])`

Where a 3D ray is inside light, darkness and sound sources: every active one, whatever its priority and whether or not it
restricts anything. Like `raycastRegions` and `raycastTokens` it returns spans and blocks nothing; pick the sources you
want by each span's `kind`, `priority`, `source` or `document`, and decide yourself whether a boundary stops the ray
(core's source edges stop a ray going in).

```js
const spans = api.raycastSources(scene, origin, destination);

// is the ray stopped by darkness, as core decides it for sight (going in)?
const isBlocked = spans.some(span => span.kind === 'darkness' && !span.startsInside);

// which lights does the ray pass through?
const lights = spans.filter(span => span.kind === 'light').map(span => span.document);

// which sounds can be heard at the destination?
const heard = spans.filter(span => span.kind === 'sound' && span.endsInside);
```

What each kind restricts, as core has it: darkness restricts `sight` and `light`; a light with a priority above 0
restricts `darkness` (its edges lose to darkness at the same priority); other lights and sounds restrict nothing.

Each source is its reach around it, cut in plan to its polygon (its angle, and other sources' edges as core cuts it by
them) and in 3D to what barriers restricting its own type (`light`, `darkness` or `sound`) hide from it, by the same
barrier rules as `raycastBarriers`. A source with its walls off is not cut by barriers. The reach is:

- a light or darkness source: a sphere of its radius (every elevation for an unbounded radius);
- a sound: within its radius in plan, and within its radius above and below it, as core works out a sound's volume
  (`PointSoundSource#getVolumeMultiplier`).

### Parameters

| Parameter     | Type            | Description            |
| ------------- | --------------- | ---------------------- |
| `scene`       | `Scene`         | Scene to raycast       |
| `origin`      | `ElevatedPoint` | Origin of the ray      |
| `destination` | `ElevatedPoint` | Destination of the ray |
| `options`     | `object`        | Optional settings      |

### Options

Unknown options are ignored. A missing `origin` or `destination` elevation throws a `TypeError`.

| Option          | Type                 | Default   | Description                                                                                   |
| --------------- | -------------------- | --------- | --------------------------------------------------------------------------------------------- |
| `elevationBias` | `'above' \| 'below'` | `'above'` | Which side of anything exactly at the ray's elevation the ray is on. Same for both directions |
| `range.min`     | `number`             | `0`       | Start of the tested part of the segment: `0` to `1`                                           |
| `range.max`     | `number`             | `1`       | End of the tested part of the segment: `0` to `1`                                             |

### Returns

`SourceSpan[]`, nearest entry first, cast afresh on every call.

#### `SourceSpan`

A `Span` (see `raycastRegions`), with:

| Property   | Type                                                                  | Description                                                 |
| ---------- | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| `document` | `AmbientLightDocument \| AmbientSoundDocument \| TokenDocument \| null` | The light, sound or token the source belongs to, if any  |
| `source`   | `PointDarknessSource \| PointLightSource \| PointSoundSource \| null`   | The live source on the viewed scene, where core has one active; else `null` |
| `kind`     | `'darkness' \| 'light' \| 'sound'`                                    | What the source is                                          |
| `priority` | `number \| null`                                                      | A light's or darkness source's priority; `null` for a sound |

Each end's `normal` is that of the surface crossed there: the source's reach (the sphere, or a sound's side or top or
bottom), a side of its polygon, the side of a shadow (the plane through the source and the barrier edge casting it), the
barrier itself where the ray passes through it, or the sphere an attenuated barrier's reach ends on. It is `null` at an
end of the tested range inside the source.

### Scenes

Sources are built from the scene's ambient lights, token lights and ambient sounds as core would build them, on every
level, whether or not the scene is viewed or the level shown, so a ray on a level that is not on screen meets its sources
too. Hidden lights and sounds, ones outside their darkness activation range, lights with no radius or angle, sounds with no
radius or no audio file, and burrowing tokens' lights emit nothing; a darkness source inside a light of higher priority,
and a light inside darkness of at least its priority, are suppressed. On the viewed scene the darkness level is the
canvas's. Only documents count: a source that exists only on the canvas, with no document behind it (one a module adds to
core's source collections itself), is left out. A span's `source` is the live source wherever core has one active for
the document (a source on a level not shown has none).

These differ from core in a few ways: suppression and cutting by other sources use those sources' shapes with walls, not
as they are cut by further sources; and a token's light is where its move ends, not where its animation shows it. They are kept until an ambient light, ambient sound, token, wall, level, active effect or the
scene changes, or core initializes a light, darkness or sound source on the viewed scene; only the sources whose data
changed are built again.

## Batches: `raycastBarriersBatch`, `raycastRegionsBatch`, `raycastTokensBatch`, `raycastSourcesBatch`

`(scene, rays, [options])`: many rays with the same options in one call into the crate. `rays` is an array of
`[origin, destination]` pairs; the result is an array with one entry per ray, in order, each exactly what the single-ray
function returns for that ray with those options (`Hit[]`, `Span[]` or `SourceSpan[]`), ties included.

```js
const rays = targets.map(target => [viewer, target]);
const hitsPerRay = api.raycastBarriersBatch(scene, rays, {edgeRestrictionType: 'sight', stop: true});
const visible = targets.filter((target, index) => !hitsPerRay[index].some(hit => hit.blocked));
```

- Options are the single-ray function's and apply to every ray; rays needing different options go in separate batches.
- Every ray is checked before any is cast: a missing elevation throws a `TypeError` naming the ray (`rays[3]`), as does an
  unknown `edgeRestrictionType`. An empty array gives an empty array.
- Any number of rays may be passed; they are cast in chunks, so memory stays bounded.
- A batch saves the cost of each call (a few microseconds a ray); most of a ray's cost is the raycast itself, which is the
  same either way.

## `distance(grid, volumeA, volumeZ, [discount])`

3D distance between two volumes, in the grid's units (`grid.distance` per space). A volume is
`{x, y, elevation, width, height, depth, shape}`, sizes in grid spaces as on a token (a `TokenDocument` is one), and every
part but `x`, `y` and `elevation` is optional:

| Left out             | The volume                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `width` and `height` | Has no footprint: it stands at `x`, `y` (otherwise those are its top-left corner and it covers spaces as a token does, a missing one of the two at the smallest size) |
| `depth`              | Is flat: on square and hex grids it is on its elevation's layer, on gridless ones it has no height             |
| `shape`              | Is core's default token shape, `RECTANGLE_1`                                                                 |
| All but `x`, `y`, `elevation` | Is a point                                                                                                   |

A volume is measured from its nearest occupied space, so two adjacent volumes are one space apart whatever their size.

```js
const grid = canvas.scene.grid;
api.distance(grid, tokenA.document, tokenB.document);                   // token to token
api.distance(grid, tokenA.document, {x: 1000, y: 800, elevation: 10});  // token to a point
api.distance(grid, tokenA.document, {x: 1000, y: 800, elevation: 0, width: 2, height: 2, depth: 2, shape: CONST.TOKEN_SHAPES.ELLIPSE_1}); // token to a sphere
```

### Parameters

| Parameter  | Type                     | Description                                                                                                  |
| ---------- | ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `grid`     | `BaseGrid`               | The grid to measure on, normally the token's `scene.grid`                                                     |
| `volumeA`  | `Volume`                 | `{x, y, elevation, width?, height?, depth?, shape?}`, such as a `TokenDocument`. One whose `x`, `y` or `elevation` is not a finite number throws a `TypeError`. Pass a `Token` placeable's `document`: a placeable's `width` and `height` are in pixels |
| `volumeZ`  | `Volume`                 | The other end                                                                                                |
| `discount` | `(grid, path) => number` | Optional: replaces the result. `path` is core's `grid.measurePath` result for the gap (`distance`, and on square and hex grids `diagonals`, ...) |

### Returns

`number`: the distance (never negative, unrounded), `0` when both arguments are the same object, or
`Infinity` when it cannot be measured.

### How each grid measures

| Grid     | Volume                                                                                         | Measurement                                                                  |
| -------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Square   | The spaces it covers: `width` × `height` × `depth`, each rounded, at least 1                   | Core's `measurePath` across the space gap, so the scene's diagonal rule applies |
| Hex      | The hexes it covers (core's cells for its shape, at its size rounded to whole spaces) and `depth` spaces up | Fewest hex steps between the nearest hexes, plus the vertical gap, through `measurePath` |
| Gridless | A box, or for the ellipse shapes a sphere or ellipsoid, from its `width`, `height` and `depth`, each at least half a space | Straight-line gap between the two volumes, through `measurePath`            |

The `discount` callback is how the PF2e/SF2e integration applies the 10-foot reach exception: on 5-foot square grids with
alternating diagonals it takes one space off a path with more than one diagonal.

```js
api.distance(grid, tokenA.document, tokenB.document, (grid, path) => (path.diagonals > 1 ? path.distance - grid.distance : path.distance));
```
