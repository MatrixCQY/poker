// Per-room message handling shared by both hosts: the Node server (server.ts) and the Cloudflare
// Durable Object (packages/cf). Everything here is about one room and one player; finding the room
// and the player (sessions, routing, creation) is the host's job.
import type { ClientMsg, ServerMsg } from "@poker/core";
import type { Player, Room } from "./room.ts";

export type RoomMsg = Exclude<ClientMsg, { t: "hello" } | { t: "ping" }>;

/** apply one message from `p` to `room`; replies (ack / history / error) go through `send` */
export function handleRoomMsg(room: Room, p: Player, msg: RoomMsg, send: (m: ServerMsg) => void): void {
  let err: string | null = null;
  switch (msg.t) {
    case "act": {
      const r = room.submit(p, msg.reqId, msg.turnSeq, msg.action);
      send({ t: "ack", reqId: msg.reqId, ...r });
      return;
    }
    case "sit": err = room.sit(p, msg.seat); break;
    case "addBot": err = room.addBot(p, msg.seat, msg.profile); break;
    case "removeBot": err = room.removeBot(p, msg.seat); break;
    case "start": err = room.start(p); break;
    case "sitOut": room.setSitOut(p, msg.value); break;
    case "rebuy": err = room.rebuy(p); break;
    case "preAction": err = room.setPreAction(p, msg.mode); break;
    case "stand": err = room.stand(p); break;
    case "show": err = room.show(p, msg.cards, msg.seat); break;
    case "rabbit": err = room.rabbit(p); break;
    case "ready": err = room.setReady(p, msg.value); break;
    case "pause": err = room.setPause(p, msg.value); break;
    case "rit": err = room.voteRit(p, msg.n); break;
    case "buyIn": err = room.buyIn(p, msg.amount); break;
    case "cancelStand": err = room.cancelStand(p); break;
    case "unstand": err = room.unstand(p); break;
    case "config": err = room.configure(p, msg.settings); break;
    case "chat": err = room.chat(p, msg.text); break;
    case "emote": err = room.emote(p, msg.id); break;
    case "throw": err = room.throwProp(p, msg.target, msg.id); break;
    case "history": send({ t: "history", hands: room.history(p, msg.limit, msg.since), ...(msg.since !== undefined ? { since: msg.since } : {}) }); return;
  }
  if (err) send({ t: "error", code: err, message: err });
}

/** may a NEW player join? (resuming with a token is always allowed) -> null, or the error code to send */
export function joinRefusal(room: Room, password: string | undefined): "need_password" | "bad_password" | null {
  if (!room.password) return null;
  if (!password) return "need_password";
  return password === room.password ? null : "bad_password";
}

/** what a (re)joining client receives after welcome: the full state and recent chat */
export function greet(room: Room, p: Player, send: (m: ServerMsg) => void): void {
  send(room.stateFor(p));
  for (const line of room.chatLog.slice(-30)) send({ t: "chat", ...line });
}
