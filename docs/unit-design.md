# Unit Design: Battalions & Monsters

Dec 3, 2026 · @Егор

## Overview and combat model

Eight player battalions face three monster types; players get breadth and combined arms, monsters get few, blunt units that a simple AI can drive. All numbers below are a first balance pass, meant to be tuned in playtests.

**Unit stats.** Every unit has max health (HP), movement points (MP), a movement type (foot, wheeled or tracked), an armor type (soft or armored) with an armor value, defence, damage cap and vision range in hexes. Morale is not in the game for now.

**Weapons.** Each unit carries a list of weapons, each with a max count. Weapon stats (accuracy, penetration, damage, range) live in the weapon profile tables. Each count makes one d100 attack roll per turn, and each hit that armor does not stop removes HP equal to the weapon's damage.

**Damage cap.** A single hit can never remove more HP than the target's damage cap: damage taken = min(weapon damage, damage cap). Infantry-type battalions have cap 1, because a shell kills a few men, not a battalion's worth. Vehicles and big monsters have cap equal to their HP. This makes high-damage weapons pay off only against large targets.

**Hit chance.**

```latex
P_{hit} = \frac{accuracy}{accuracy + resistance}
```

```latex
resistance = defence + terrain\ cover + defend\ order + range\ penalty
```

Terrain cover: forest +30, hills +20, city +20 (vehicles −10 instead), swamp 0, open 0. Overlays add to it: fortification +20, village +10, road 0. Player foot units get +10 accuracy in close combat in a city.

**Rivers.** Rivers run along hex edges, not through hexes. Crossing a river edge costs +1 MP; vehicles (Can't Cross Rivers) may cross only by a bridge. A bridge removes the extra MP and lowers the assault penalty. Major (impassable) rivers are not in the game yet.

- Defend order: +15 while the unit holds a defend order.
- Range penalty: +10 per hex beyond the first, the same for every weapon.
- River penalty: +20 when the target is **assaulted** across a river edge without a bridge, +10 when assaulted over a bridge. Ordinary fire is never affected.

**Line of sight.** Traced from hex centre to hex centre; only the hexes in between matter (a unit in a forest can be seen, the forest gives it cover).
- Forest, city and village block, unless the observer or the target is on hills.
- Hills block, unless both the observer and the target are on hills.
- A line exactly along a hex edge is blocked only if both hexes beside it block. Adjacent hexes always see each other.
- A side sees a hex if any of its units has it within vision range and in line of sight. Direct fire needs the shooter's own line of sight; Indirect Fire needs only that the side sees the target.

**Standing orders.** Set per unit, separate from the turn order, kept until changed; the enemy does not see them.
- Return fire: any targets / light armor only (armor below 50, soft included) / heavy armor only / never. Also governs the defender's first shots in an assault.
- Retreat on losses: a slider from Off to 90% HP. A unit that took losses this turn and is at or below that share of its max HP falls back one hex, to the enterable neighbouring hex farthest from the enemy (ZOC ignored), after the fire phase and before assaulters advance.

**Transport.** Motorized infantry is two units: the riflemen (Motorized Infantry, a foot battalion with the stats of an Infantry Battalion) and the vehicles that carry them (APC Battalion: light armor, machine guns). A Motorized Group is 2 Motorized Infantry in 2 APCs.
- Transports have a capacity, passengers a size: a transport carries passengers whose sizes add up to its capacity. APC capacity 1; Infantry, Motorized Infantry, Anti-Tank and Mortar battalions have size 1. Vehicles and towed artillery can't ride.
- Embark is a turn order of the passenger: board a friendly transport in its own hex or the next one (also next to where the transport's move order takes it this turn). Disembark is a passenger's order: get out into the transport's hex or a hex next to it (also around where it is going). Both happen at the end of the turn, after fire and retreats: first passengers get out, then units board. If the chosen hex is no longer next to the transport, the passenger gets out in the transport's hex; if there is no room, it stays aboard.
- The transport can belong to another player of the same side. A transport's standing order decides who may board: only units of its own force (default) or any friendly unit.
- Passengers move with the transport and take no stacking slot. They have no vision and no zone of control, can't shoot, can't be targeted, and the enemy doesn't see them. On the map a passenger has no counter of its own: a small token sits in the corner of its transport's counter, and the transport's panel lists who is aboard. A unit ordered to embark has an order, so it gets no defence bonus that turn.
- Passengers suffer with their transport: when the transport loses a share of its max HP, each passenger loses half of that share of its own max HP (rounded, at least 1). Example: an APC (6 HP) loses 2 HP, so the battalion inside (10 HP) loses round(10 × 2/6 × 0.5) = 2.
- If the transport is destroyed, its surviving passengers are put down in the transport's hex (a full-HP APC destroyed costs the battalion inside half its HP).
- In a scenario file a unit marked `"aboard": true` starts inside a transport of its force in the same hex.

**Stop on contact.** A move-order option: the unit halts before its next step once an enemy it did not see at the start of the turn is within its vision.

**Assault.** An attack on an adjacent target can be declared as an assault (an extra option of the attack order). Units with melee weapons (Crawlers, Hermit Tank) always assault.
- Melee weapons (marked *Melee*) are used only in an assault, never for ordinary fire or ordinary return fire.
- The defender fires first, with all its weapons that reach (melee included), against every assault on it. The assaulter suffers that damage, and only then attacks with what is left (weapon counts shrink with the lost HP).
- The assaulter rerolls each miss once: P_hit(assault) = 1 − (1 − P_hit)².
- At the end of the turn a surviving assaulter takes the target hex if no enemy is left there and it can step in (free stack slot; vehicles cannot step over an unbridged river). Zone of control does not stop this advance.

**Armor save.** Armor works like a tabletop armor save: it gives the target a chance to ignore a hit, and penetration lowers that chance. After a hit, roll d100; if the roll is at or below the save, the hit is ignored.

```latex
save = \max(0,\ armor\ value - penetration)
```

```latex
P_{damage} = P_{hit} \times \left(1 - \frac{save}{100}\right)
```

Armor value and penetration are both on a 0–100 scale. Soft units have armor 0, so every hit on them deals damage. Example: an AT gun (penetration 55) hits a Hermit Tank (armor 90), so the save is 35% and about two hits in three get through.

**Weapon attrition.** Weapon counts shrink in proportion to remaining health, rounded to the nearest whole count. They are recomputed whenever health changes. Lost weapons are picked at random, weighted by current count, and the unit info panel shows current and max counts. Healing restores counts the same way.

Worked example: an infantry battalion's rifles (accuracy 30, damage 1) fire at Crawlers (defence 15) in a forest one hex away. Resistance is 15 + 30 = 45, so each of 8 rolls hits 40% of the time, about 3.2 HP per turn.

## Player units

Weapons are listed as name ×max count; their stats are in the weapon profiles below. Armor shows the armor value for armored units. Vision is in hexes.

| Unit | HP | MP | Move type | Armor | Defence | Damage cap | Vision | Weapons | Special abilities |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Infantry Battalion | 10 | 2 | Foot | Soft | 20 | 1 | 1 | Rifles ×8; Machine guns ×2 | — |
| Motorized Infantry | 10 | 2 | Foot | Soft | 20 | 1 | 1 | Rifles ×8; Machine guns ×2 | Passenger (size 1): rides in an APC Battalion |
| APC Battalion | 6 | 3 | Wheeled | Armored 30 | 10 | 6 | 1 | Machine guns ×2 | Transport (capacity 1); Can't Cross Rivers; Can't Use Assault |
| Light Tanks | 8 | 4 | Tracked | Armored 40 | 15 | 8 | 2 | Light guns ×3; Coaxial MGs ×3 | Breakthrough; Can't Cross Rivers |
| Medium Tanks | 8 | 3 | Tracked | Armored 60 | 10 | 8 | 1 | Main guns ×2; Coaxial MGs ×3 | Breakthrough; Can't Cross Rivers |
| Recon Battalion | 6 | 5 | Wheeled | Soft | 25 | 1 | 5 | Carbines ×4; Armored-car MGs ×2 | Disengage; Can't Cross Rivers |
| Anti-Tank Battalion | 6 | 2 | Foot | Soft | 15 | 1 | 1 | AT guns ×3 | Can't Use Assault |
| Field Artillery | 6 | 2 | Wheeled (towed) | Soft | 10 | 1 | 1 | Howitzers ×3 | Indirect Fire; Deploy; No Return Fire; Can't Cross Rivers; Can't Use Assault |
| Mortar Battalion | 6 | 2 | Foot | Soft | 15 | 1 | 1 | Mortars ×4 | Indirect Fire; Can't Use Assault |
| Heavy Howitzer Battalion | 6 | 1 | Wheeled (towed) | Soft | 5 | 1 | 1 | Heavy howitzers (203 mm) ×3 | Indirect Fire; Area Fire; Deploy (2 turns); No Return Fire; Can't Cross Rivers; Can't Use Assault |

### Player weapon profiles

| Weapon | Accuracy | Penetration | Damage | Range (hexes) | Used by |
| --- | --- | --- | --- | --- | --- |
| Rifles | 30 | 0 | 1 | 1 | Infantry, Motorized Infantry |
| Carbines | 25 | 0 | 1 | 1 | Recon |
| Machine guns | 40 | 10 | 1 | 1 | Infantry, Motorized Infantry, APC Battalion |
| Armored-car MGs | 35 | 10 | 1 | 1 | Recon |
| Coaxial MGs | 35 | 10 | 1 | 1 | Light Tanks, Medium Tanks |
| Light guns | 40 | 25 | 1 | 1 | Light Tanks |
| Main guns | 45 | 40 | 2 | 2 | Medium Tanks |
| AT guns | 45 | 55 | 3 | 2 | Anti-Tank |
| Howitzers | 35 | 30 | 2 | 2–8 | Field Artillery |
| Mortars | 30 | 10 | 1 | 2–4 | Mortar Battalion |
| Heavy howitzers (203 mm) | 45 | 65 | 4 | 3–12 | Heavy Howitzer Battalion (Area Fire, scatter 10% + 4% per hex, max 60%) |

## Monster units

Monsters have few types and mostly short-range attacks, so the AI only needs to pick a target and close in. They have no special abilities. Crawlers move as foot, the Hermit Tank as tracked.

| Unit | HP | MP | Move type | Armor | Defence | Damage cap | Vision | Weapons | AI role |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Crawlers | 12 | 3 | Foot | Soft | 15 | 1 | 1 | Claws ×8 | Mass, rush the nearest target |
| Carapace Crawlers | 10 | 2 | Foot | Armored 85 | 15 | 2 | 1 | Mandibles ×6 | Lead crawler waves, soak fire |
| Hermit Tank | 12 | 2 | Tracked | Armored 90 | 5 | 12 | 2 | Claws ×4; Heavy cannon ×1 | Slow breaker, hit the strongest position |

### Monster weapon profiles

| Weapon | Accuracy | Penetration | Damage | Range (hexes) | Used by |
| --- | --- | --- | --- | --- | --- |
| Claws (Melee) | 25 | 0 | 1 | 1 | Crawlers, Hermit Tank |
| Mandibles | 35 | 20 | 1 | 1 | Carapace Crawlers |
| Heavy cannon | 60 | 70 | 4 | 1 | Hermit Tank |

Rifles still hurt armored monsters, but weakly: against Carapace Crawlers (armor 85) only 15% of rifle hits get through, against an AT gun's 70%.

## Special abilities

Only player units have special abilities. Passive abilities are always on; togglable ones the player switches on or off.

| Ability | Unit | Type | Effect |
| --- | --- | --- | --- |
| Breakthrough | Light tanks, Medium Tanks | Togglable | Move into a hex just vacated by a destroyed or retreating enemy, ignoring enemy zones of control for that move. |
| Disengage | Recon Battalion | Passive | Ignores enemy zones of control when leaving an adjacent hex. |
| Indirect Fire | Field Artillery, Mortar Battalion | Passive | Fires at any visible hex within weapon range; no line of sight needed. |
| Deploy | Field Artillery, Heavy Howitzer Battalion | Passive | Cannot fire in a turn it has moved. Heavy Howitzers pack up when they move (or retreat) and must then stand still for 2 full turns before they can fire again. They start a battle deployed. |
| Area Fire | Heavy Howitzer Battalion | Passive | Fires at a hex, not at a unit: any hex within weapon range, seen or in the fog of war. Each shell may scatter into a neighbouring hex (see Area Fire below). |
| No Return Fire | Field Artillery, Heavy Howitzer Battalion | Passive | A unit attacked by this artillery cannot fire back at it, and the artillery never fires back when it is attacked. |
| Can't Cross Rivers | APC Battalion, Light Tanks, Medium Tanks, Recon Battalion, Field Artillery, Heavy Howitzer Battalion | Passive | Vehicles cross a river only by a bridge. |
| Can't Use Assault | Anti-Tank Battalion, Field Artillery, Mortar Battalion, APC Battalion, Heavy Howitzer Battalion | Passive | The unit attacks only by fire, never by assault. |

## Area Fire (heavy artillery)

Corps artillery shells a **hex**, not a unit. The order is given on any hex within weapon range (3–12 for the Heavy Howitzer), whether the side sees it or not, so it can fire into the fog of war.

- **Scatter, per shell.** Every shell of the volley rolls separately. With the scatter chance it lands in a random neighbouring hex of the map instead of the aimed one. Scatter chance = min(max, base + per-hex × distance); for the 203 mm howitzer 10% + 4% per hex, at most 60% (22% at 3 hexes, 42% at 8, 58% at 12). The chance is shown when the battery is selected and a hex is hovered (on a phone: the first tap aims, the second fires), and on the order's target mark.
- **What a shell hits.** A shell falls on one random unit in the hex where it lands, of **either side**: a scattered shell can hit friendly units next to the target. That unit then rolls hit and armor save as usual (hit chance with the normal range penalty, cover and defend bonus; damage cap applies). A shell on an empty hex does nothing. Passengers inside a transport are never hit directly: they suffer through their transport.
- **What the player learns.** The firing side always sees where its shells fell. It learns what they hit only in hexes it saw during the fire phase. The side under fire sees the shells that hit its units.
- Area Fire is resolved with the other fire, at the same time; nobody fires back at it.

## Balance notes

These are first-pass numbers; expected damage per turn below is the main thing to check in playtests. All cases are at range 1 and count every weapon the attacker has.

| Attacker → target | Expected damage per turn | Target HP |
| --- | --- | --- |
| Infantry → Crawlers, open | 6.8 | 12 |
| Crawlers → Infantry, forest | 2.7 | 10 |
| Infantry → Carapace Crawlers, open | 1.5 | 10 |
| Anti-Tank → Crawlers, open | 2.3 | 12 |
| Anti-Tank → Carapace Crawlers, open | 3.2 | 10 |
| Anti-Tank → Hermit Tank | 5.3 | 12 |
| Medium Tanks → Hermit Tank | 2.3 | 12 |
| Hermit Tank → Medium Tanks | 4.6 | 8 |
| Heavy Howitzers → Hermit Tank, 8 hexes, open | 3.4 if no shell scatters, ≈ 2.0 with the 42% scatter | 12 |

The Hermit Tank takes more than half of a Medium Tank battalion's HP in one turn, so players should meet it with AT guns and artillery rather than tanks.

Open question:

- [ ] Does the soft/armored type still need to exist, now that soft simply means armor 0? It could stay as a tag for targeting rules later.
