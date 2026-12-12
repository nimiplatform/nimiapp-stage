# Stage

Stage brings together partner performances, hosted conversations, camera editing and clip production. See [the user guide](NIMI_APP.md) for the controls and the media sent for each operation.

## Check a performance

A partner performance uses a partner from Home. A hosted conversation can start without a partner. Switch between them and the camera editor to confirm that the portrait description and camera instructions stay separate. Review generated assets before saving them to a device.

## Run and build

Use the Node and pnpm versions in `package.json`. Run `pnpm install --frozen-lockfile`, then `pnpm dev` with a signed-in Nimi Home in Developer Mode. Use the Nimi button on the side to open Nimi Center, or choose a model from the current task. Verify that switching between offline voice-over and hosted live dialogue in the cloning form opens separate model settings.

For a Web reconnection check, keep a draft open and interrupt the connection after a production job has started. Reconnect to the same workspace and select **Check original job**. Confirm the original job is queried once monitoring resumes and no second job is submitted.

Run `pnpm run typecheck`, `pnpm run test:app` and `pnpm exec nimi-app check --production`. The desktop renderer uses `pnpm run build`. For hosted Web use `pnpm run build:release`. The built assets alone do not exercise a camera, microphone or live partner session.
