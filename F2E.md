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
        - Under each provider set to `Raycast`, its levels, each a checkbox and a slider for the share hidden on one line: lesser, standard and greater (defaults: lesser 25% for barriers and 20% for creatures, standard 50%, greater 75%, all checked but greater for creatures). The cover is the highest checked level reached; raycasting never falls back to the centre line
        - `Creature Size Rule` (on by default): only creatures two or more sizes larger than both the attacker and the target give more than lesser cover. Off, any creature, or a crowd, gives the cover of the share hidden
        - The rules give at most standard cover for creatures; check greater under `Token Cover` to allow more
        - With barriers raycast, all of the target hidden shows `No Line of Effect`, and is full cover in rolls
        - `Arrow Slit` is a centre line marking; with barriers raycast, draw an arrow slit as a narrow gap: a target behind it has greater cover from a far attacker, while an attacker beside it sees out through it
        - A creature directly in line hides all of a target its size or smaller, whatever its own size; one to the side hides more the larger it is
    - `Stack Cover` (off by default): when a barrier and a creature both give the same level of cover, it is raised by one level (two lesser make standard, two standard make greater). Otherwise, and when off, the higher counts, as in the rules
    - Left to the GM, as the rules say: leaning around a corner, and a much larger creature getting no cover from a narrow obstacle
    - Shown above a token while hovering it with one of your tokens controlled
    - Added to strikes and spell attacks against the target as the system's `Cover` effect, for that roll only
    - `Take Cover` (action and effect in the module's `Take Cover` compendium): while a target has the effect, its calculated cover is raised for each attacker, standard to greater and anything less to standard
        - The effect also gives standard cover's +2 to AC, to Reflex saves against area effects and to Stealth, or while prone only +4 to AC against ranged attacks (prone with nothing in the way is no cover otherwise)
        - It does nothing while `Automatic Cover` is off; use the system's `Take Cover` then
        - `game.pf2e.actions.get('take-cover').use()` gives this effect while `Automatic Cover` is on, and the system's `Cover` effect while it is off
        - It is removed by hand when Take Cover ends (moving, attacking, falling unconscious)
        - The system's own `Take Cover` item is unchanged: its `Cover` effect is a fixed level against everyone
    - Standard and greater cover are added to checks they help (lesser cover helps AC alone), with a `Cover` choice in the roll's window
        - Reflex saves against areas (SF2e's area and automatic fire too): from the point of origin of the area placed for the spell or action (the last one, or the last one the token is in), or from the creature for an emanation, and for a cone or line not placed. A burst not placed gives none. The system places areas at no height, so a burst is taken to be level with the creature saving
        - Stealth checks to Hide and Sneak, where the creature stands when rolling: one roll is against every observer, so it has the least cover from any of them. They are the tokens targeted, else the opponents in the scene the player can see (all not hidden, for a GM), without those that have no line of effect
    - The cover one creature has from another, calculated or set, is kept as a token mark in an effect on the observer (`target:mark:f2e-cover-lesser`, `-standard`, `-greater`, or `-full` for no line of effect). Attacks, Hide and Sneak, areas starting from a creature, hovering and predicates all read it
        - Calculated cover is updated by the active GM's client, for the scene it views, just after a token, wall or region changes. Without a GM viewing the scene it stays as it was
        - No effect for no cover, nor for tokens hidden by the GM or dead
        - One for a token behind something that blocks sight is unidentified, so a player's sheet does not name it. Darkness and the range of senses are not considered
        - Cover from an area's own point of origin has no observer to keep it, so it is calculated for the save
    - The roll's window has a `Target Cover` choice, set to the cover calculated: None +0, Lesser +1, Standard +2, Greater +4 or Full +∞. It replaces the calculated cover for that roll; a `Take Cover` effect on the target still counts
        - Full cover is a miss whatever is rolled, also when the window is skipped
        - The chat message shows the cover when it was changed from the calculated one, and whenever it is full
- Visibility and cover between two tokens, set by the GM
    - The spy button of a token's HUD opens a window with every other creature in the scene, both ways: how each sees the token (`Observed`, `Concealed`, `Hidden`, `Undetected`) and the token's cover from it (`Calculated`, or a fixed level), and the same from the token's side. The `All` row sets every one
    - Kept as the system's token marks, in an effect on the observer for visibility and another for cover, for each token, so predicates can use them (`target:mark:f2e-hidden`, `target:mark:f2e-cover-greater`). Removed when the token is deleted
    - In attacks and their damage the target has the condition for that roll, and is off-guard to an attacker hidden or undetected to it. The roll's window and message name the flat check, which is rolled by hand
    - An observer's sight does not show a token hidden to it, though hearing and other senses do; nothing shows it an undetected one. A player sees what any of their tokens with vision does
    - A cover level set replaces the calculated one in attacks, Hide and Sneak; `Take Cover` still raises it. It does not count for areas measured from a point, nor while `Automatic Cover` is off
    - The effects of an undetected token are unidentified, so a player only sees that there are some
    - Hide, Sneak, Seek and attacking do not change it: the GM does
- Compendiums
    - Custom feat and effect for manual toggle if target is off guard
    - `Take Cover` action and effect that raise the calculated cover
- Settings
    - (GM) Automatic cover; barrier and token cover by none, centre line or raycast, with the share hidden for each level; whether the two stack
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

## Other Modules

- [PF2e Visioner](https://github.com/roi007leaf/pf2e-visioner) works out visibility with checks of its own against walls. While it is active, this module corrects them with its raycast, so barriers, wall heights and levels count:
    - Sound: a creature is not heard through barriers that block sound (Visioner's own blocks, such as walls and Silence, stay)
    - Line of sight: decided by the raycast from the observer's centre to the target's visibility test points, except while the observer peeks or sees only within an angle
    - Lighting: a light's shape keeps its shadows and the lit areas beyond them when another module overlaps it with a token's, so a token in a barrier's shadow is not lit
    - Cover, while `Automatic Cover` is on: its cover between two tokens is this module's (set or calculated), and its cover from a point (templates, remembered positions) is calculated by this module from there. No line of effect is greater cover to it. Its rule elements, Cover regions and peeking still apply over it; its own settings for walls and creatures, ledges, tiles, Sniping Duo and the aim-aiding rune do not
        - Keep its `Enable Auto-Cover` on: off, its Hide and Sneak use only cover set by hand. Both modules then add the bonus to attack rolls; the system keeps the higher circumstance bonus, so the same level counts once, but lowering the level in this module's `Target Cover` choice does not lower Visioner's

## Not implemented

### Difficult Terrain

I have taken a quick look at difficult terrain but at the point where it can produces unsatisfactory results even on square grids and it was not a simple fix to extend to other grid types I have not worked on it. I am open to suggestions on how to make it work or any MR/PR that is submitted.

### Flanking

This modules provides a compendium with an `Off Guard Toggle (Feat)` and an `Off Guard Toggle (Effect)`. These can be given to Players (feat/effect) and NPCs (effect). Combined with disabling the `Flanking Detection` automation this is a useable way to do flanking.
