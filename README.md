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

To support all restriction types this module adds a new region behavior, `Define Barrier`. In its basic mode it creates barriers on the region's top, bottom and/or sides. The new behavior allows setting the restriction types available (normal, limited, proximity, reverse proximity, with thresholds and attenuation) and the direction of the barrier(s) (blocking only going into or only going out of the region). The behavior also has advanced options that allows creating roofs: its top becomes sloped faces, Manual (a ridge along a direction: gables, sheds, saltboxes, sawtooth) or Auto (following the outline: hips, gables, cones, valleys).

### Functionality

Barriers are read by the module's raycast (`raycastBarriers` in the [API](API.md)), which walks a 3D segment through a cached index of the scene's barriers. That raycast replaces core's flat wall checks wherever something needs to know whether a ray gets through:

- Collision testing: `Token#checkCollision` and anything asking core's polygon backends, for every restriction type
- Movement: whether a move can be made, which grid spaces a token occupies, and which of its points count for entering regions
- Vision: whether a token can be seen
- Lighting: whether a point is lit or in darkness (light perception, darkness blinding vision, sources suppressing each other, region behaviors suppressed by light or darkness)
- Sound: whether a sound can be heard

### Visualization

With the `Realistic Perception` setting on, vision, lighting, darkness and the sound field on the Sounds layer are drawn from barriers in 3D instead of core's flat wall sweep, using the walls of the source's level and the levels it sees. Core's sweep still applies the scene's bounds, the radius, the vision angle and other sources' edges.

- Every top/bottom barrier is a floor (a roof's faces sloped): at each point the floor shown is the highest one at or below the source, else the lowest bottom of the source's level and the levels it sees. Levels are not floors themselves: an upper floor needs a region with a bottom barrier (or a core `Define Surface`) where it is solid, and elsewhere a source sees down to the levels below, their walls casting shadows there
- A floor on a level the source's level does not see (not in its level visibility) is never lit, though it still hides what is beneath it: the shape is drawn over the source's level and the levels it sees, so a token that climbs past its ceiling into an unseen level before it changes level does not reveal its own level's map
- A floor is lit where a ray from the source reaches it; barriers between them cast shadows on it (shadows inside the lit area are holes, lit areas past a shadow are islands)
- The floor lighting is compiled to WebAssembly from Rust (`wasm/`) and runs in a few Web Workers, off the main thread: while a source moves, it keeps its last shape until the new one is ready, a frame or two later. If the WebAssembly cannot load, sources are drawn with core's flat sweep

With the setting off, barriers still apply through the raycast, and are handed to core as far as it can show them:

- Region barrier sides are added to core as wall edges on the region's levels, with their restrictions, thresholds, attenuation and direction (no height, as core's edges have none)
- Region barrier tops/bottoms are added to core as surfaces for light, darkness, sight and sound; core's surfaces only block, so normal, proximity and reverse proximity block outright from both sides and limited does not block
- Token movement always goes through the raycast, so barriers stop tokens with all their rules either way; barrier sides that restrict movement also clip move-restricted regions (such as templates) as walls do, at every elevation

### Reveal Under Surfaces

Core hides a higher level's art (and tiles with `Surface` occlusion) above a token only where an occluding `Define Surface` region is over the token, so a room seen through its door stays roofed. With the `Reveal Under Surfaces` setting on (separate from `Realistic Perception`), a token's line of sight also hides them where it reaches into an occluding region above it:

- It is core's `Vision` occlusion, with the line of sight cut down to the occluding regions above the token, so art over open ground (a bridge, a crane, a walkway) stays when seen from beneath
- Revealed art is hidden outright, as under a surface; the viewed level's own art and tiles at or below its top keep core's behavior
- Only scenes with occluding surfaces on the viewed level are affected; in them, tiles set to core's `Vision` occlusion are limited to those regions too

## General Grid Enhancements

- Settings
    - (GM) New scene default grid type
    - (GM) New scene default level name
    - (GM) New scene default level top elevation
    - (GM) New scene default level bottom elevation
    - (GM) Cone template internal angle for each grid type, for the template tools and the cones the system places (blank keeps the system's angle)
    - (GM) Cone template snapping angle for each grid type (blank keeps the system's snapping, 0 disables it)
- Scenes (options on the Levels tab of Scene Config)
    - `Change Levels by Elevation`: a token whose movement ends at an elevation within another level moves to that level (below the lowest level to the lowest, above the highest to the highest), while the levels stack with no gaps or overlaps
    - `Absolute Elevations`: elevations show and are entered as stored (token and placeable HUDs, tooltips, ruler labels), instead of relative to the viewed level's bottom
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
            - On the Regions layer a roofed region shows its roof plan at half opacity (faces shaded by the way they slope, with ridge, hip and valley lines); the behavior's window shows the roof's eave and ridge heights
            - Show Roof (on by default): off, the roof is left out of what sources show where it is the floor they see, so it stays unexplored; from under it the inside shows as usual
            - The raycast uses the roof exactly; the visualizer draws light and vision on the roof's faces, and with the visualizer off roofs are not handed to core (its surfaces are flat)
    - `Flatten Shapes` button: merges a region's shapes into polygons covering the same area
        - Replace the region's shapes with polygons tracing the area they cover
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
