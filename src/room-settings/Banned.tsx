// The people who were banned, and the way back for them.
import BannedPeople from "../BannedPeople";
import { roomName } from "../lib/people";
import { Section } from "./parts";
import type { RoomSettingsState } from "./state";

export default function Banned(props: { s: RoomSettingsState }) {
  return (
    <Section title="Banned people" intro="They can't join again until you unban them.">
      <BannedPeople roomId={props.s.id} roomName={roomName(props.s.room())} />
    </Section>
  );
}
