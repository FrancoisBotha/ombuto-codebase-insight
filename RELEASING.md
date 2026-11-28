# Releasing

Ombuto Codebase Insight is published to npm as
[`ombuto-codebase-insight`](https://www.npmjs.com/package/ombuto-codebase-insight),
so users run it with `npx ombuto-codebase-insight`. Releases are published by
CI (`.github/workflows/ci.yml`) from a `v*` git tag. Nobody runs
`npm publish` by hand.

## What CI does

CI does not run on ordinary pushes or pull requests. It runs for a `v*` tag,
or when you start it by hand: **Actions → CI → Run workflow**, or
`gh workflow run CI --ref master`. Each run starts with the `smoke` job on
windows-latest, macos-latest and ubuntu-latest:

1. `npm ci`, the unit tests (`npx vitest run --project unit tests/unit`) and
   the renderer build (`npm run build`).
2. `npm pack`, then `scripts/ci/check-tarball.mjs` checks the tarball. It must
   hold the runtime files (the launcher, `src/`, `dist/renderer/`, the icons,
   grammars, C4 and model registry files, and `docs/Data Model/Schema.ddl`),
   must not hold `node-llama-cpp`, and must be under 30 MB packed. The packed
   and unpacked sizes appear in the job summary.
3. `scripts/ci/smoke-launch.mjs` installs the tarball in a clean temp
   directory, runs `ombuto-codebase-insight --version`, then opens a small
   fixture git repository with it (under `xvfb-run` on Linux). The step passes
   when the main window has loaded and fails if the app crashes or the window
   has not loaded in time.

On a `v*` tag, the `publish` job runs after all three smoke jobs pass. It
checks that the tag is `v` plus the `version` in `package.json`, builds the
renderer, and runs `npm publish --provenance --access public`.

You can run the smoke test locally from a checkout:

```sh
npm ci
npm run build
npm pack --json > pack.json
node scripts/ci/check-tarball.mjs pack.json
node scripts/ci/smoke-launch.mjs ombuto-codebase-insight-<version>.tgz
```

## One-time setup: the `NPM_TOKEN` secret

The publish job signs in to npm with a repository secret named `NPM_TOKEN`.

1. On npmjs.com, sign in as an owner of the package (or, before the first
   release, the account that will own it). Go to **Access Tokens** and
   create a **granular access token** with **Read and write** permission,
   limited to the `ombuto-codebase-insight` package. Before the first
   publish, when the package doesn't exist yet, use a token that can publish
   new packages, and narrow it afterwards. Allow it to bypass two-factor
   authentication, or the CI publish fails.
2. On GitHub, open the repository's **Settings → Secrets and variables →
   Actions**, choose **New repository secret**, name it `NPM_TOKEN` and paste
   the token.
3. Replace the token before it expires. The secret's name must not change.

Provenance needs no extra secret: the job has `id-token: write` permission,
and npm links the published version to the workflow run that built it.

## Cutting a release

1. Start from an up-to-date `master`. Nothing checks `master` between
   releases, so run CI by hand first (`gh workflow run CI --ref master`) and
   wait for it to pass. A tag whose smoke jobs fail publishes nothing.

   ```sh
   git checkout master
   git pull
   ```

2. Bump the version. `npm version` updates `package.json` and
   `package-lock.json`, commits the change, and creates the matching
   `v<version>` tag:

   ```sh
   npm version patch   # or minor, or major, or an exact version: npm version 0.2.0
   ```

   Use semantic versioning. Pre-releases (`npm version prerelease --preid=beta`)
   work the same way.

3. Push the commit and the tag:

   ```sh
   git push origin master --follow-tags
   ```

   If you tagged by hand instead, push the tag on its own:
   `git push origin v<version>`. The tag must be exactly `v` plus the
   `package.json` version (for example `v0.2.0` for `0.2.0`), or the publish
   job stops before publishing.

4. Watch the **CI** workflow run for the tag in the repository's Actions tab.
   The three smoke jobs run first, then **Publish to npm**.

If the publish job fails after the tag is pushed, fix the problem on
`master`, bump to a new version and tag again. npm does not let you publish
the same version twice, so don't move an existing tag.

## Checking the published package

Once the publish job is green, check the package from a directory outside
the checkout, so npx uses the registry and not your local copy:

```sh
npx ombuto-codebase-insight@<version> --version
```

It should print `<version>`. For example,
`npx ombuto-codebase-insight@0.2.0 --version` prints `0.2.0`. Then run
`npx ombuto-codebase-insight@<version> <path-to-a-git-repo>` and check that
the app opens and starts analysing the repository. The npm page should show
the new version with a provenance badge linking to the workflow run.
