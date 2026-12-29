# Design

## Who uses it
- People making dance tracks for a party or a performance. Comfortable with phones, not with audio software.
- Laptop for longer editing, phone for quick changes and listening.
- Why they open it: "join these parts of these songs and let me hear it", then share or download the MP3.

## Choices
- Fonts: system UI font; tabular numbers for every time.
- Colours: tokens in `src/ui/tokens.css`; an orange accent. One colour per song (`src/colors.ts`), used for its swatch and its parts.
- Save model: autosave with a status tag (Saved / Saving / Not saved, retrying). Undo and Redo for every change; removing a part or song also shows an Undo toast.
- Times are typed the way people say them: "2:19", "2:19.5" or "139".
- Navigation: home (Mixes) and one editor per mix at `/m/<id>`. Phone uses a Mix / Songs view bar; desktop shows songs on the left.
- Touch: the first tap on a part selects it, so swiping over the timeline still scrolls. Once selected it can be dragged; its ends trim; the white dots set fades.
