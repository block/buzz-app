import { invoke } from "@tauri-apps/api/core";

export type GoogleMeeting = Readonly<{ meetingUri: string }>;

/** Whether this computer holds a Google connection, and whether a sign-in
 * started from any screen is still waiting for the browser. */
export type GoogleMeetStatus = Readonly<{
  connected: boolean;
  connecting: boolean;
}>;

/** Native commands in src-tauri/src/google_meet.rs. */
export const meet = {
  status: () => invoke<GoogleMeetStatus>("google_meet_status"),
  connect: () => invoke<void>("google_meet_connect"),
  cancel: () => invoke<void>("google_meet_connect_cancel"),
  disconnect: () => invoke<void>("google_meet_disconnect"),
  create: () => invoke<GoogleMeeting>("google_meet_create"),
};

export const message = (error: unknown) =>
  typeof error === "string"
    ? error
    : error instanceof Error
      ? error.message
      : "Something went wrong. Try again.";

/** The message posted in the conversation. */
export const meetingText = (meeting: GoogleMeeting) =>
  `Started a Google Meet: ${meeting.meetingUri}`;
