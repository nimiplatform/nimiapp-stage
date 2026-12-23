# Stage

Bring a portrait to life with a Nimi partner. Send a message or record a question, hear the partner’s reply and see it performed on stage. You can also talk to a hosted character or transform a camera feed.

## Start a performance

1. Connect Stage to your Runtime and add a partner in Nimi Home.
2. Select **Choose performance model** to open **Portrait performance** in Nimi Center. You can also open Nimi Center with the Nimi button on the side. The partner’s language and voice follow the partner settings in Home.
3. Import a single-person portrait, or generate one in **Production** and choose **Use on stage**.
4. Select the partner and choose **Go live**. Use **Speak** to record a question, or select an existing audio file under **Use a recorded question** and choose **Transcribe recording**. Review the transcript before sending it.
5. **Interrupt** pauses local playback and closes the old reply’s input. Conversation continues in the same room. The media service can still have a short tail of old audio buffered.
6. Choose **End session**. Stage shows when the service confirms the session has ended. For billing details, check the service’s usage record.

**Hosted model conversation** uses the selected real-time model for the character’s answers. Choose a portrait, write a persona and open the session. Type a message or enable the microphone. **Live camera edit** sends the camera feed to your selected video transformation model after you enable the camera. Both modes can apply reference images while live.

In a hosted conversation, **Interrupt** pauses playback. If your microphone is on, it keeps sharing audio until you choose **End session**. Once the service confirms the interruption, choose **Resume playback** to hear replies again without typing. This leaves your microphone setting unchanged. Playback also resumes when the service accepts your next text message.

## Produce a clip

Open **Production** to generate a portrait, synthesize or clone a voice, animate a portrait with a recording and action cues, or create a short video from ordered images and audio. Choose **Edit video or lip sync** to apply a specific operation to a source clip. Sound effects can be placed at overlapping times. For super-resolution, choose a supported target size. Some cloud implementations require an accessible HTTPS video URL. Save the completed result using **Save file**.

**Voice-over** uses your default voice in Nimi Center. Select **Choose model and default voice** to change it. For a single job, select a preset or cloned voice and enter its ID. When cloning a voice, select **Offline voice-over** or **Hosted live dialogue** before choosing the model. Each purpose has its own model setting.

## If your Web connection drops

Keep the page open. Stage stops local audio and video capture. When you reconnect to the same workspace, the conversation and text drafts remain. Select your files again and start a new live session when ready. If Stage already received a production job ID, select **Check original job** to see its progress or result. Stage never resubmits that job automatically. **Dismiss without canceling** removes the reference and the job may still use credits.

Closing the page, signing out or switching workspaces clears these drafts and job references.

## Files and costs

Stage sends portraits, voice samples, prompts and video to the service selected for that task. Cloud jobs and live performance can use provider credits. Partner voice input captures audio only while recording. Hosted microphone and camera capture continue until the session closes. A cloned voice may expire or be restricted to its selected purpose.

Live performances use Alibaba Cloud RTC through Nimi’s media player. Its SDK stores a device identifier locally and sends device and session identifiers, call activity, connection quality and error reports to Alibaba Cloud. If the performance service disconnects, Stage stops playback and capture. Start a new session when you’re ready.

If a model is missing, use the model button for the current task or open Nimi Center with the Nimi button on the side. If a live session has no confirmed closing receipt, check the provider’s usage record before opening another one.
