# App changesets

The app in `cloud/` is versioned as one product, `hypequery-app`: the web and
executor images of a release always share its version. This is separate from the
repository's root `.changeset/`, which versions the npm packages.

A change that someone running the app would notice needs a changeset. From
`cloud/`:

```bash
pnpm changeset
```

Choose `hypequery-app`, then the bump:

| Bump | When |
|---|---|
| major | Whoever runs it must do something: a renamed or newly required setting, a manual migration, a removed API |
| minor | A new feature, including one whose migration runs by itself |
| patch | A fix |

Write the note for the person upgrading. For a major, say what they must do.

How a release is made: `docs/release-commands.md`, "The self-hosted app".
