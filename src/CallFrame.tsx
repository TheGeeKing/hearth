// The call: Element Call in a frame, served from its own origin. The frame has
// no access to Tauri commands. It posts widget messages to this window, which
// hands them to the backend's widget driver, and the driver's replies are
// posted back to the frame. The frame is mounted once (in Chat).
import { listen } from "@tauri-apps/api/event";
import { createSignal, Show } from "solid-js";
import { callFromWidget, startCall, stopCall } from "./lib/api";
import { onSettledAsync } from "./lib/lifecycle";

type Call = { roomId: string; url: string; origin: string };

const [call, setCall] = createSignal<Call | null>(null);
const [starting, setStarting] = createSignal(false);
const [problem, setProblem] = createSignal("");

export const callRoomId = () => call()?.roomId ?? null;
export const callProblem = problem;

// Element Call needs WebRTC and a microphone API. The call frame runs in this
// same engine, so if they are missing here, the call cannot work (some Linux
// WebKitGTK builds ship without WebRTC).
function canCall() {
  return typeof window.RTCPeerConnection === "function" && !!navigator.mediaDevices?.getUserMedia;
}

export async function openCall(roomId: string, join = false) {
  if (starting()) return;
  setProblem("");
  if (!canCall()) {
    setProblem("Calls are not available with this system's WebKitGTK (no WebRTC support).");
    return;
  }
  setStarting(true);
  try {
    const dark = !window.matchMedia("(prefers-color-scheme: light)").matches;
    const started = await startCall(roomId, join ? "join" : "start", dark);
    setCall({ roomId, ...started });
  } catch (e) {
    setProblem(String(e));
  } finally {
    setStarting(false);
  }
}

export async function leaveCall() {
  setCall(null);
  await stopCall().catch(() => {});
}

export default function CallFrame() {
  return (
    <Show when={call()} keyed>
      {(c) => <Frame call={c} />}
    </Show>
  );
}

function Frame(props: { call: Call }) {
  let frame!: HTMLIFrameElement;

  onSettledAsync(async (cleanup) => {
    const fromFrame = (e: MessageEvent) => {
      if (e.origin !== props.call.origin || e.source !== frame.contentWindow) return;
      const msg = e.data as { api?: string; action?: string } | null;
      if (!msg || typeof msg !== "object") return;
      // The call page says it is finished (hang up).
      if (msg.api === "fromWidget" && msg.action === "io.element.close") {
        leaveCall();
        return;
      }
      callFromWidget(JSON.stringify(msg)).catch((err) => console.warn("call relay", err));
    };
    window.addEventListener("message", fromFrame);
    cleanup(() => window.removeEventListener("message", fromFrame));
    const unlisten = await listen<string>("call-to-widget", (e) => {
      try {
        frame.contentWindow?.postMessage(JSON.parse(e.payload), props.call.origin);
      } catch (err) {
        console.warn("call relay", err);
      }
    });
    cleanup(unlisten);
  });

  return (
    <div class="call-overlay" role="dialog" aria-label="Call">
      <div class="call-bar">
        <strong>In a call</strong>
        <button class="danger" onClick={leaveCall}>
          Leave
        </button>
      </div>
      <iframe
        ref={frame}
        class="call-frame"
        title="Call"
        src={props.call.url}
        allow="camera; microphone; display-capture; autoplay; fullscreen"
        referrerpolicy="no-referrer"
      />
    </div>
  );
}
