# Annotated shelf photos

Photos for `pnpm eval:scan` (see `scripts/eval-scan/README.md`): `name.jpg` (straight from the
iPhone, full resolution) and `name.json` (the books on it). Vary the shelves: lighting, angle,
thin spines, vertical and horizontal books, foreign titles, several rows. About 30 to 40 books a
photo, 15 to 20 photos.

```json
{ "books": [{ "title": "Le Petit Prince", "author": "Antoine de Saint-Exupéry" }] }
```

`pnpm eval:scan --draft-annotations` writes `name.draft.json` for each photo without annotation:
the books a strong model reads on it. Check every line against the photo (add the books it
missed, unreadable ones included, remove the ones it invented), then rename it `name.json`.

Photos of a home library, and the list of its books, are personal: everything here except this
README is git-ignored (photos, annotations, drafts, and `.cache/`, the saved model answers).
