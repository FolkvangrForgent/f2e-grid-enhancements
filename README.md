![](https://img.shields.io/badge/Foundry-v14-informational)
![Latest Release Download Count](https://img.shields.io/github/downloads/FolkvangrForgent/f2e-grid-enhancements/latest/module.zip)
![Forge Installs](https://img.shields.io/badge/dynamic/json?label=Forge%20Installs&query=package.installs&suffix=%25&url=https%3A%2F%2Fforge-vtt.com%2Fapi%2Fbazaar%2Fpackage%2Ff2e-grid-enhancements&colorB=4aa94a)

> **AI Disclaimer** - AI is used for code review and code generation.

# Grid Enhancements

This module adds various features to enhance the functionality of grids in various systems. A full list of features can be found below and in specific system pages. If you are looking for a particular feature or are having an issue please open up an `Issue`! This module also provides an [API](API.md) for macro or other module use.

## Barriers

The highlight of this module is the support for what I am calling barriers. Barriers are an abstraction of walls into 3D space; Allowing directional normal, limited, proximity, and reverse proximity restrictions. Walls and Regions' `Define Surface` are natively accepted as sources for barriers. A new region behavior `Define Barrier` is also added to give more advanced way to add barriers.

### Walls

This module adds optional support for wall elevation that can be enabled or disabled on a per wall per top/bottom basis. This is added to be an alternative to the level based workflow that core seems to be pushing. A wall is assumed to exist as a barrier spanning each level it exists in or every level if levels is empty. If a barrier's top is ever below its bottom it is ignored. Below is how configuration affects a wall:
| Configured  | Bottom                                              | Top                                             |
| ----------- | --------------------------------------------------- | ----------------------------------------------- |
| Neither     | Level's bottom (-Infinity on a wall with no levels) | Level's top (Infinity on a wall with no levels) |
| Only top    | Level's bottom (-Infinity on a wall with no levels) | Configured top                                  |
| Only bottom | Configured bottom                                   | Level's top (Infinity on a wall with no levels) |
| Both        | Configured bottom                                   | Configured top                                  |

### Regions

To support all restriction types this module adds a new region behavior, `Define Barrier`. In its basic mode it creates barriers on the region's top, bottom and/or sides. The new behavior allows setting the restriction types available (normal, limited, proximity, reverse proximity, with thresholds and attenuation) and the direction of the barrier(s) (blocking only going into or only going out of the region). The behavior also has advanced options that allows creating roofs: its top becomes sloped faces, Manual (a ridge along a direction: gables, sheds, saltboxes, sawtooth) or Auto (following the outline: hips, gables, cones, valleys). A roof rises from the region's bottom, so the whole roof, gable ends included, follows `Top` and the flat underside follows `Bottom`; `Sides` does not apply.

What only core's surfaces do has behaviors of its own, with the same meaning as in `Define Surface`: `Define Occlusion` (core's `Occlusion`), `Define Exposure` (core's `Reveal Elevated Surface`) and `Define Culling` (core's `Cull Tokens`), each placed at the region's top, bottom or both. Their faces are handed to core as surfaces with just those, whatever the perception settings, so a scene needs no extra `Define Surface` regions for them. Exposure suits a balcony or walkway with an open edge: core works it out in plan, so on a roof over walls it shows a band past the walls. A `Define Barrier` roof on the region shapes them all: it is handed over face by face, each at its lowest point, so a token anywhere under a roof opens its art and one standing on it does not. These surfaces count on the region's levels and on every level that sees one of them (level visibility), so a floor can sit on its own level alone; core matches its own `Define Surface` regions on their levels only. `Define Surface` is still the choice for a scene that must work without this module. Two buttons in the module's settings convert a scene's (or every scene's) documents, only where the result does exactly the same; the rest is left as it is and listed with why. `Convert to Module` replaces `Define Surface` behaviors with this module's, of the types chosen: a barrier for what the surface restricts, at its placement without sides, and the matching behaviors for the rest. `Convert from Module` goes back to core, as chosen: tops and bottoms become `Define Surface` behaviors (merged per placement), barrier sides become walls on the region's levels, and walls' own heights become the levels they cover whole. A roof, a direction, thresholds or a restriction other than `None` or `Normal` at a top or bottom has no `Define Surface`; sides covering only part of a level's height have no walls. Converted behaviors are deleted, and converting back may not give the same result, so conversions cannot be undone: back up the world first.

### Levels

Barriers treat a level as a collection of documents, not a slice of height. A level's `Visible Levels` (core's level visibility) chooses which collections make up what is perceived from it:

- A source, ray or token on a level uses the walls, regions, sources and tokens on that level, on its `Visible Levels`, and those on no level. Documents on any other level take no part: they neither block nor are seen, whatever their height
- Elevation matters only within those documents, in 3D: whether a ray gets past a barrier, which floor is the highest under a source. A level's bottom and top never include or leave out a document, so a token that has risen past its level's top still sees the tops of its level's regions below it
- A level's height still sets where the view is drawn: floors between the source's level's bottom and the source hide what is beneath them, and where no barrier floor is under a point the floor is the lowest bottom of the source's level and its `Visible Levels`
- While a token moves to another level, what it sees past the height of the level it is leaving is saved to the fog of war of the level it is at, not to that of the level it is leaving

This follows core, which draws the art of the viewed level and of every level it sees, above it and below (upper ones hidden where an occluding surface opens them), and counts a token on every level that sees the token's. Core matches walls, regions and its own surfaces on their own levels only; barriers use `Visible Levels` throughout.

What hides what is up to the scene:

- An upper level is solid only where a region on it has a bottom barrier (or a `Define Surface`); elsewhere a source sees down through it. Seen from above, that floor is lit like any other
- Seen from below, core draws the upper level's art over the view unless an occluding surface opens it. Give upper floors `Define Occlusion` (or use `Reveal Under Surfaces`) so the art shown matches what is perceived

### Functionality

Barriers are read by the module's raycast (`raycastBarriers` in the [API](API.md)), which walks a 3D segment through a cached index of the scene's barriers. That raycast replaces core's flat wall checks wherever something needs to know whether a ray gets through:

- Collision testing: `Token#checkCollision` and anything asking core's polygon backends, for every restriction type
- Movement: whether a move can be made, which grid spaces a token occupies, and which of its points count for entering regions
- Vision: whether a token can be seen
- Lighting: whether a point is lit or in darkness (light perception, darkness blinding vision, sources suppressing each other, region behaviors suppressed by light or darkness)
- Sound: whether a sound can be heard

### Perception Settings

The `Enhanced Perception Mode` setting, a checkbox and a choice of `2D` or `3D`, sets how vision, lighting, darkness and the sound field on the Sounds layer are drawn; unchecked, core draws them. Alongside them:

- What a token detects, whether a point is lit and whether a sound is heard are always decided by the raycast, so wall elevations, levels and barriers count all along the ray
- `Enhanced Perception Shape`: the shape of vision and detection ranges, `Sphere` (the default), measured in 3D, or `Cylinder`, core's, in plan and within the range up or down. Ranges are drawn as a sphere only in `3D` mode

In `3D` mode, they are drawn from barriers in 3D instead of core's flat wall sweep, using the walls of the source's level and the levels it sees. Core's sweep still applies the scene's bounds, the radius, the vision angle and other sources' edges.

- Every top/bottom barrier is a floor (a roof's faces sloped): at each point the floor shown is the highest one at or below the source, else the lowest bottom of the source's level and the levels it sees. Levels are not floors themselves: an upper floor needs a region with a bottom barrier (or a core `Define Surface`) where it is solid, and elsewhere a source sees down to the levels below, their walls casting shadows there
- Floors come from the source's level and its `Visible Levels` at any height ([Levels](#levels)); a floor on any other level is neither lit nor hides what is beneath it
- A floor is lit where a ray from the source reaches it; barriers between them cast shadows on it (shadows inside the lit area are holes, lit areas past a shadow are islands)
- A vision range (sight and light perception) drawn as a sphere sees a floor below the token less far across; the line of sight has no range, so lit areas show at any distance. With the scene's `Vision by Grid Distance` option the range follows the grid's distance rule instead, elevation included, and is seen by grid spaces, cut by walls
- The floor lighting is compiled to WebAssembly from Rust (`wasm/`) and runs in a few Web Workers, off the main thread: while a source moves, it keeps its last shape until the new one is ready, a frame or two later. The canvas waits for the WebAssembly before it is made. If it cannot load, the module turns itself off for the session and says so, leaving everything to core; if it fails later, the module asks for a reload

With `Enhanced Perception Mode` off or in `2D` mode, core's flat sweep draws them, and barriers are handed to core as far as it can show them. `2D` sweeps only the walls (by their elevation, else their level's) and barrier sides at the source's elevation, from its level and its `Visible Levels`, so a low wall does not cut the view of a source above it and a wall on a level it sees does:

- Region barrier sides are added to core as wall edges on the region's levels, with their restrictions, thresholds, attenuation and direction (no height, as core's edges have none)
- Region barrier tops/bottoms are added to core as surfaces for light, darkness, sight and sound; core's surfaces only block, so normal, proximity and reverse proximity block outright from both sides and limited does not block. A roof is added face by face, each flat at its lowest point
- Token movement always goes through the raycast, so barriers stop tokens with all their rules either way; barrier sides that restrict movement also clip move-restricted regions (such as templates) as walls do, at every elevation

### Reveal Under Surfaces

Core hides a higher level's art (and tiles with `Surface` occlusion) above a token only where an occluding `Define Surface` region is over the token, so a room seen through its door stays roofed. With the `Reveal Under Surfaces` setting on (separate from the perception settings), a token's line of sight also hides them where it reaches into an occluding region above it:

- It is core's `Vision` occlusion, with the line of sight cut down to the occluding regions above the token, so art over open ground (a bridge, a crane, a walkway) stays when seen from beneath
- Revealed art is hidden outright, as under a surface; the viewed level's own art and tiles at or below its top keep core's behavior
- Tiles set to core's `Vision` occlusion keep core's behavior: they are revealed wherever a token sees
- Art drawn with another module's shader is left to core
- Explored areas keep showing what a token saw under an occluding region, instead of core drawing the higher level's art back over them once the token leaves. What is seen now still shows as seen. It is saved with each user's fog of war of the scene and level, and resetting the fog clears it
- While a token's vision is shown, pointing the mouse at an occluding region does not open it, as core does wherever the ground is explored: what the token saw under it is open already

Fog of war has no height: seen from above, the top of an overhead surface (a rampart walk, a roof) would explore the ground under it too. With `Explore Surfaces From Above` off (the default), a token looking down past its level's top explores only the ground there, and the tops that stop its sight are saved to the fog of the level they are on. On, it explores both on its own level

## General Grid Enhancements

- Settings
    - (GM) New scene default grid type
    - (GM) New scene default level name
    - (GM) New scene default level top elevation
    - (GM) New scene default level bottom elevation
    - (GM) Cone template internal angle for each grid type, for the template tools and the cones the system places (blank keeps the system's angle)
    - (GM) Cone template snapping angle for each grid type (blank keeps the system's snapping, 0 disables it)
    - (GM) Token shape for each grid type, for a token whose prototype token has no shape set (core's: an ellipse on hex grids, a rectangle otherwise)
- Scenes (options on the Levels tab of Scene Config)
    - `Absolute Elevations`: elevations show and are entered as stored (token and placeable HUDs, tooltips, ruler labels), instead of relative to the viewed level's bottom. In a HUD, `-10` is an elevation of -10 and `+10` of 10, not a change from the current one
- Scenes (option on the Visibility tab of Scene Config)
    - `Vision by Grid Distance` (in `3D` Enhanced Perception Mode): vision and detection ranges are measured by the grid's distance rule, elevation included (a stack of octagons for alternating diagonals, a cube for equidistant ones), and a space is seen when its centre is in sight and within range, measured to the floor there, cut by walls so nothing shows past them. No effect on gridless scenes, where the range settings' shapes apply
- Lights (option in the basic section of ambient light and token light config, under the radius)
    - `Light by Grid Distance`: the light's radius is measured by the grid's distance rule, elevation included, and a space is lit when its centre is in range, cut by walls, as bright as its centre. A darkness (`Negative`) darkens by spaces the same way, evenly across each, and stops light only as high above and below each space as the grid's measure reaches there. Its attenuation and animation are ignored, on gridless scenes too, where the radius stays a circle. It snaps to grid intersections, or to centres for a dim radius of a half grid distance
- Tokens
    - HUD button to switch between the two variants of a shape
- Regions
    - `Draw Grid Spaces` from core equivelent on gridless scenes
    - `Create Shapes from Controlled Tiles` button
        - Creates polygon shape from the tiles opaque area (or the rotated rectangle if threshold is 0)
        - Opens a window where settings can be changed to get the perfered results
    - `Define Barrier` behavior
        - Allows setting barriers on top bottom and side of a region
            - These can be configured simillarly to core wall options
                - limited, proximity, reverse proximity, thresholds, attenuation and a one-way direction
        - Can give the region a roof (Advanced Options): None, Manual or Auto, with a pitch in degrees
            - Auto follows the region's outline: a face rises from every edge, so squares and hexagons get pyramids, rectangles hipped ends, circles cones, and L shapes, crosses or groups of hex cells valleys where the outline turns in
                - Each ridge end is a hip with two optional gables, each a share of the end's depth: Lower Gable (up from the eaves, a vertical gable end) and Upper Gable (down from the ridge, set back on the hip). Both 0% is a hip; together 100% or more a gable (a classic gable on a rectangle, crossing gables on an L, T or cross); only lower a jerkinhead (half-hip); only upper a Dutch gable; both, a gable end, a band of hip and a set-back gable. Where faces meet at a point (pyramid, cone) the end stays a hip
            - Manual has a straight ridge along its direction, at a ridge position across the region (facing the direction, 0% is the left side and 100% the right), with a face rising to it from each side at the same pitch: 50% is a gable, 0% or 100% a shed, anything between a saltbox (the longer face's eave sits lower)
                - Ridge Count repeats that across the region: a sawtooth with the ridge at 0% or 100%, a row of gables at 50%
            - Vertical steps inside the region (between sawtooth teeth, a Dutch gable's set-back wall) are steep faces a pixel wide, so nothing slips through them
            - The roof's eaves sit at the region's bottom and it rises from there at the Pitch (on Manual, the longer face's eave; a saltbox's other one sits higher). The region's top can be left empty; a top lower than the ridge flattens the roof to fit
            - On the Regions layer a roofed region shows its roof plan at half opacity (faces shaded by the way they slope, with ridge, hip and valley lines) on the levels its roof reaches between its eaves and ridge, or while it is selected; the behavior's window shows the roof's eave and ridge heights
            - Show Roof (on by default): off, the roof is left out of what sources show where it is the floor they see, so it stays unexplored; from under it the inside shows as usual
            - The raycast uses the roof exactly; the visualizer draws light and vision on the roof's faces; core gets each face as a flat surface at its lowest point (for occlusion, exposure and culling, and with the visualizer off for blocking)
    - `Reshape Shapes` button: merges a region's shapes into polygons covering the same area, with options in its window
        - Grow or shrink every outline by a number of pixels and a shape: growing adds everything within the shape of the outline. The shape defaults to the one the scene's grid measures distance by (a circle on gridless scenes, a square, octagon or diamond by the diagonal rule, a hexagon on hex grids), and can be changed
        - Simplify, dropping corners within a number of pixels of the outline, or smooth, rounding every corner to a radius of a number of pixels (parts and gaps narrower than twice it go)
        - With every option at 0 it only merges the shapes
- Lighting
    - Wall elevation support
        - Uses modules raycast for determining if a point is lit or in darkness (light perception, darkness blinding vision, sources suppressing each other, region behaviors suppressed by light or darkness)
        - Visualization
- Move
    - Wall elevation support
        - Uses modules raycast for determining if a move can be done
        - Uses modules raycast for which grid spaces a token occupies and which of its points count for entering regions
- Collision testing (`Token#checkCollision` and anything asking core's polygon backends)
    - Uses modules raycast for every restriction type, with darkness and priority light sources for sight, light and darkness
- Sound
    - Wall elevation support
        - Uses modules raycast for determining if a sound can be heard
        - Visualization
- Vision
    - Wall elevation support
        - Uses modules raycast for determining if a token can be seen
        - Visualization

## Specific Grid Enhancements

- [Pathfinder2e (PF2e)](F2E.md)
- [Starfinder2e (SF2e)](F2E.md)

## Languages

- English

## AI Tools

- Claude Sonnet 5.5
- Claude Opus 5.5
