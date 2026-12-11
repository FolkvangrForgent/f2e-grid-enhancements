# Pathfinder2e & Starfinder2e - Grid Enhancements

**WARNING** - This integration uses a lot of function patching and so it may break if FoundryVTT or the systems update.

## Features

### General Improvements

- Areas
    - Snapping
        - Origin
            - `point` snaps to centers
            - `emanation` snaps to centers or vertices
            - `burst` snaps to vertices
            - `cone` snaps to centers or midpoints or vertices
            - `line` snaps to midpoints or vertices
        - Angle
            - `cone` defaults for the general [cone template settings](README.md#general-grid-enhancements): 60° on hex and 90° on square and gridless grids, snapping in 30° steps on hex, 45° on square and 15° on gridless
- Auras
    - Accurate shape border
    - Accurate shape textures
    - Accurate shape highlight
    - Custom `containsToken` function
        - Supports [Wall Elevation](README.md#wall-elevation)
        - Visual auras are blocked by sight walls
        - Auditory auras are blocked by sound walls
        - Other auras are blocked by movement walls
        - Algorithm overview
            - Determine if a token is in range of the token emitting an aura
            - Generate a shell of points on the token the aura may be affecting, constraining these by barriers
            - Check from the center of the token emitting the aura to shell points around the token, if any do not collide then the aura is applied
    - Only activate on grids with units of `'ft'`, `'feet'`, or `''` (`'meter'` or `'m'` are also supported but grid units are unaffected)
- Cover (`Automatic Cover` setting, on by default)
    - `Barrier Cover` (walls and barriers blocking movement) and `Token Cover` (creatures, not ones hidden from players) each give cover by `None`, `Centre Line` (the default) or `Raycast`
    - `Centre Line`, the rules as written: a line between the centres of the attacker and the target, in 3D between the centres of their volumes
        - Through a wall or barrier that blocks movement (with [Wall Elevation](README.md#wall-elevation) and levels): standard cover
        - Through a wall marked `Arrow Slit` (in the wall's window): greater cover, except for an attacker beside the wall, who shoots through it without penalty
        - Through another creature: lesser cover, or standard cover when that creature is two or more sizes larger than both the attacker and the target
    - `Raycast`, a GM's ruling from the rules' examples: how much of the target barriers, or creatures, hide from the attacker, from the best place in its own space (rays from its centre and a grid of `Raycast Origins` to a side over its space, 5 by default, 1 for its centre alone, to points 8 per grid space over the target's surface)
        - Under each provider set to `Raycast`, its levels, each a checkbox and a slider for the share hidden on one line: lesser, standard and greater for barriers, lesser and standard for creatures (defaults: lesser 25%, standard 50%, greater 75%, all checked). The cover is the highest checked level reached; raycasting never falls back to the centre line
        - Creatures give at most standard cover, and the higher of barriers' and creatures' cover applies
        - With barriers raycast, all of the target hidden shows `No Line of Effect`, and is full cover in rolls; none of it hidden, with no cover, shows `Clear Line of Effect`
        - `Arrow Slit` is a centre line marking; with barriers raycast, draw an arrow slit as a narrow gap: a target behind it has greater cover from a far attacker, while an attacker beside it sees out through it
        - A much larger creature in the way hides more of the target
    - Left to the GM, as the rules say: leaning around a corner, and a much larger creature getting no cover from a narrow obstacle
    - Shown above a token while hovering it with one of your tokens controlled
    - Added to strikes and spell attacks against the target as the system's `Cover` effect, for that roll only; `Take Cover` is still applied by hand
    - The roll's window has a `Target Cover` choice, set to the cover calculated: None +0, Lesser +1, Standard +2, Greater +4 or Full +∞. It replaces the calculated cover for that roll; a `Take Cover` effect on the target still counts
        - Full cover is a miss whatever is rolled, also when the window is skipped
        - The chat message shows the cover when it was changed from the calculated one, and whenever it is full
- Compendiums
    - Custom feat and effect for manual toggle if target is off guard
- Settings
    - (GM) Automatic cover; barrier and token cover by none, centre line or raycast, with the share hidden for each level
    - (GM) Default reach exception toggle
    - (GM) Disable auras on defeated creatures
- Tokens
    - Custom `distanceTo` function with support for all shapes and grids
    - Dimension (Width, Height, and Depth) enforcement on creation or resizing
        - Whole numbers or 1/2 for tokens below 3/4 for hex and square maps
        - At least 1/2 for gridless maps

### Hex Improvements

- Auras
    - Support via extending system implementation
- Tokens
    - Reach enforcement support
        - Support via extending system implementation
    - Additional tiny token snap points

### Square Improvements

### Gridless Improvements

- Auras
    - Support via extending system implementation
- Tokens
    - Reach enforcement support
        - Support via extending system implementation

## Not implemented

### Difficult Terrain

I have taken a quick look at difficult terrain but at the point where it can produces unsatisfactory results even on square grids and it was not a simple fix to extend to other grid types I have not worked on it. I am open to suggestions on how to make it work or any MR/PR that is submitted.

### Flanking

This modules provides a compendium with an `Off Guard Toggle (Feat)` and an `Off Guard Toggle (Effect)`. These can be given to Players (feat/effect) and NPCs (effect). Combined with disabling the `Flanking Detection` automation this is a useable way to do flanking.
