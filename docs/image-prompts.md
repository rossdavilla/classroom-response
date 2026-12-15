# Monocle illustrations: instructions for Claude in Chrome + ChatGPT

Use these to make (or remake) Monocle's illustrations with ChatGPT's image
generator. The style is set in `docs/style-guide.md` ("Illustrations").

## How to run it (for Claude in Chrome)

1. Open a new tab at https://chatgpt.com and start a **new chat**. The user is
   already signed in; if not, stop and ask them to sign in.
2. Send the **style message** below first, on its own. Wait for ChatGPT to
   reply that it's ready.
3. Send one **image prompt** at a time, in the order listed. Wait until the image
   has fully finished drawing before doing anything else.
4. Check the image against the checklist. If it fails, reply in the same chat
   with what to fix (for example "Remove the text" or "Make the background pure
   white") and check again. Two retries at most; then keep the best one and
   note the problem.
5. Download it: hover the image, click the download button, and save it as a PNG.
6. Rename the file to the name given, and move it to
   `~/GitHub/classroom-response/web/img/`. Replace any file with the same name.
7. Repeat for the next prompt in the same chat, so the style stays consistent.

## Checklist for every image

- Fine-line etched/engraved ink drawing in a deep plum-black, not a cartoon,
  not 3D, not a photo
- One object, centered, with clear space around it
- A soft, rounded blob shape behind it in pale icy blue or sage green
- A few short orange-red accent strokes; nothing else brightly colored
- Pure white background, square
- **No text, letters, numbers, logos, brand marks, hats, or human faces**

## Style message (send first)

> I'm making a set of matching spot illustrations for a calm, modern classroom
> web app called Monocle. Please use this exact style for every image I ask for
> in this chat:
>
> - A detailed fine-line etched ink illustration, like a vintage engraving,
>   with cross-hatching for shading, drawn in a deep plum-black ink (#351E28).
> - Behind the object, a soft, smooth, rounded organic blob shape filled with a
>   flat pale color (I'll say which: icy blue #D7EFFF or sage jade #AEB8A0).
>   The object overlaps the blob's edge a little.
> - A few short, bold accent strokes in persimmon orange-red (#FF5C34), such
>   as motion lines or sparkle rays. No other bright colors unless I ask.
> - Pure white background, square 1:1 image, the object centered with
>   generous empty space around it.
> - No text, letters, numbers, logos or brand marks anywhere. No people's faces.
>   No hats of any kind.
>
> Reply "Ready" and wait for my first image.

## Image prompts

### 1. `classroom-waiting.png` (student Classroom tab, nothing presented yet)

> A round monocle with a thin chain, resting on top of a small stack of two
> closed hardcover books. Icy blue blob behind. Three short persimmon sparkle
> rays near the monocle's lens, as if it just caught the light.

### 2. `gradebook-empty.png` (student Gradebook tab, nothing graded yet)

> A folded paper airplane gliding upward to the right, its nose just lifting
> off a sheet of lined paper. Sage jade blob behind. Persimmon motion lines
> trailing behind the airplane.

### 3. `signin-welcome.png` (sign-in page)

> A smartphone lying at a slight angle, with a round monocle resting on its
> screen so the lens magnifies part of the blank screen. Icy blue blob behind.
> A small persimmon sparkle on the edge of the lens.

### 4. `answer-sent.png` (student page right after answering)

> A sealed paper envelope tilted slightly, with a round wax seal on the flap
> pressed with a simple check-mark shape. Sage jade blob behind. Short
> persimmon motion lines as if it was just sent.

### 5. `find-class.png` (student page asking for a student ID)

> An old-fashioned brass key on a small ring with a blank round paper tag tied
> to it. Icy blue blob behind. Persimmon sparkle rays near the key's teeth.

### 6. `location-help.png` (attendance help, for step 7)

> A vintage pocket compass with its lid open, the needle pointing up and to
> the right. Sage jade blob behind. A small persimmon pulse of three curved
> lines radiating from the needle tip.

## After all six

List which files were saved, and any image that needed retries or still has a
problem.
