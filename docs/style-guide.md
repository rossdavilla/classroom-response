# Monocle style guide

Monocle is a calm, clear classroom tool. It should feel quiet on a student's
phone and read from the back row on a projector. The palette comes from the
Pinterest Palette 2026 (Cool Blue, Jade, Plum Noir, Wasabi, Persimmon), led by
**Cool Blue and Jade** with **Plum Noir** for text and buttons. Wasabi and
Persimmon are used sparingly, as small sparks.

Monocle takes its *flow* from Top Hat (Start → Open → Closed → Responses;
Classroom and Gradebook tabs) but never its look: no Top Hat purple, logo,
hat imagery or names.

## Colors

| Token | Hex | Name | Use |
|---|---|---|---|
| `--plum` | `#351E28` | Plum Noir | All body text, headings, primary buttons, the presenter's active step |
| `--plum-hover` | `#4A2D3A` | | Hover on plum buttons |
| `--plum-muted` | `#6B5560` | | Secondary text, labels, timestamps (6.8:1 on white) |
| `--blue-50` | `#F3FAFF` | | Page background |
| `--blue-100` | `#D7EFFF` | Cool Blue | Selected rows, chosen answers, info banners, nav pill, progress track |
| `--blue-600` | `#2F6A9A` | | Links, focus ring, chart bars, the "answered" progress fill |
| `--jade-100` | `#E6EBDF` | | Soft panels, "correct" background |
| `--jade` | `#AEB8A0` | Jade | Illustration backdrops, dividers with character, the monocle's chain |
| `--jade-700` | `#4F5D45` | | Correct-answer text, ticks and bars (7:1 on white) |
| `--wasabi` | `#E9F056` | Wasabi | "Your answer" marker, small highlights. Always with plum text, never as text |
| `--persimmon` | `#FF5C34` | Persimmon | Live dot, unread dot, illustration accent strokes. Never for text (3:1) |
| `--persimmon-700` | `#B3341A` | | Error text; error background `#FDE9E3` |
| `--border` | `#D5DEE6` | | Card and input borders |
| `--white` | `#FFFFFF` | | Cards, the presenter screen |

Contrast checked: plum on white 15.4:1, on Cool Blue 12.9:1, on Jade 7.4:1,
on Wasabi 12.5:1; blue-600 on white 5.8:1.

**Charts:** bars `--blue-600` on a `--blue-100` track; the correct answer's bar
turns `--jade-700` only when "Show correct answer" is on. Word clouds give each
word its own color from ten readable hues (`#2F6A9A #B3341A #4F7A3A #7A4E8C
#C2410C #1F7A7A #A23A72 #4A5FB5 #8A6D1F #9C5BB5`, all 4.5:1 or better on white),
picked from the word itself so it keeps its color as answers arrive. Heat
maps run Cool Blue → Wasabi → Persimmon.

## Type

- System fonts (San Francisco on Apple devices, Segoe UI on Windows): fast,
  sharp, nothing to download, nothing sent to a font service.
- Headings: weight 700 to 800, letter-spacing −0.02em, like the palette's bold
  grotesk titles. Page titles 2rem on phones ("Classroom", "Gradebook").
- Body 1rem / 1.5. Labels and small print 0.875rem in `--plum-muted`.
- Presenter: the question at `clamp(1.8rem, 3.4vw, 4.2rem)`, choices at
  `clamp(1.4rem, 2.8vw, 3.4rem)`; readable from 15 m on a 2 m screen.

## Shape and space

- Radius: 14px cards, 10px buttons and inputs, 999px pills (join code, badges,
  nav tab highlight).
- Spacing steps: 4, 8, 12, 16, 24, 32, 48px.
- Cards are white on the Cool Blue 50 page with a 1px border and no heavy
  shadow. One soft shadow (`0 1px 2px rgba(53,30,40,.06), 0 4px 16px rgba(53,30,40,.05)`)
  on floating things only: bottom tab bar, sheets, the presenter's step bar.
- Touch targets at least 44px tall.

## Components

- **Primary button:** plum background, white text. **Secondary:** white with
  plum border. **Quiet:** a text link in blue-600.
- **Answer choice (student):** a full-width row with a letter tile on the left;
  chosen row gets a Cool Blue fill and a plum 2px border, plus a small Wasabi
  "Your answer" tag after the question closes.
- **Badges/pills:** Cool Blue with plum text ("Open"), Jade-100 with jade-700
  ("Correct"), white with border ("No correct answer").
- **Bottom tab bar (student):** Classroom and Gradebook, icon over label; the
  active tab's icon sits in a Cool Blue pill, as in the references.
- **Presenter step bar:** ‹ › | Open · Closed · Responses joined as one segmented
  control; active step plum with white text.
- **Empty states:** an illustration (see below), a bold title, one short line.

## Monocle mark

A round lens (Cool Blue fill, plum ring) with a short Jade chain ending in a
Persimmon bead. Drawn in SVG (`web/img/monocle.svg`) so it stays sharp as the
favicon and the header logo. Wordmark "Monocle" in plum, weight 800.

## Illustrations

One consistent style for every image:

- **Fine-line etched ink drawing** (like a vintage engraving) in Plum Noir,
  of one everyday object.
- Set on a **soft, rounded organic blob** of Cool Blue (`#D7EFFF`) or Jade
  (`#AEB8A0`) behind the object.
- A few **short Persimmon (`#FF5C34`) accent strokes** (motion lines, sparkle
  rays). Optionally one small Wasabi (`#E9F056`) detail.
- **Transparent or pure white background**, square, object centered, no text,
  no logos, no people's faces.
- Exported as PNG at 1024×1024, shown at about 220px wide.

The prompts for each image are in `docs/image-prompts.md`.

## Voice

Plain, warm, short. "We'll show the question here when class starts." Not
"No active polling instances." Students are never named on a projector screen.
