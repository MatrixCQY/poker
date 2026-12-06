// What a given viewer is allowed to see. The deck and other players' hole cards never leave the server
// (except contenders' cards after showdown).
import type { Card } from "./cards.ts";
import { type HandResult, type Legal, type Street, type Table, legalActions, potTotal } from "./game.ts";

export interface SeatView {
  index: number;
  occupied: boolean;
  name: string;
  stack: number;
  isBot: boolean;
  profile: string | null;
  connected: boolean;
  sittingOut: boolean;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  streetBet: number;
  /** chips put into the pot this hand (all streets, public information) */
  contributed: number;
  lastAction: string | null;
  /** own cards, revealed cards (null entries = still face down), or null when fully hidden */
  hole: (Card | null)[] | null;
  holeCount: number;
}

export interface TableView {
  handNo: number;
  street: Street;
  dealer: number;
  board: Card[];
  toAct: number;
  turnSeq: number;
  currentBet: number;
  minRaise: number;
  pot: number;
  actionDeadline: number;
  seats: SeatView[];
  mySeat: number;
  legal: Legal | null;
  lastResult: HandResult | null;
  config: Table["config"];
  /** viewer-only extras filled in by the server */
  preAction?: PreAction | null;
  /** your queued pre-action fires at this time (server clock) unless you cancel it or act first */
  preActionAt?: number | null;
  standPending?: boolean;
  /** after leaving the seat: chips that "back to my seat" would restore (null = nothing to undo) */
  standUndo?: number | null;
  /** public: which hole cards each seat chose to show after the hand */
  shownCards: Record<number, number[]>;
  /** all-in runout waiting for the run-it-N vote */
  runoutPending: boolean;
  /** viewer-only: current vote state, filled in by the server */
  rit?: { deadline: number; max: number; votes: Record<number, number>; voters: number[] } | null;
}

/** queued decision for the viewer's next turn (server-side, survives disconnects) */
export type PreAction = "checkFold" | "check" | "callAny";

export function viewFor(t: Table, viewerSeat: number): TableView {
  const revealed = new Set(t.street === "showdown" ? t.lastResult?.revealed ?? [] : []);
  // all-in runouts show everyone's cards before the board is dealt (desktop behaviour)
  if (t.runoutPending) t.seats.forEach((s, i) => { if (s.inHand && !s.folded) revealed.add(i); });
  const shown = t.street === "showdown" ? t.shownCards ?? {} : {};
  return {
    handNo: t.handNo,
    street: t.street,
    dealer: t.dealer,
    board: [...t.board],
    toAct: t.toAct,
    turnSeq: t.turnSeq,
    currentBet: t.currentBet,
    minRaise: t.minRaise,
    pot: potTotal(t),
    actionDeadline: t.actionDeadline,
    mySeat: viewerSeat,
    legal: viewerSeat >= 0 ? legalActions(t, viewerSeat) : null,
    lastResult: t.lastResult,
    config: t.config,
    runoutPending: !!t.runoutPending,
    shownCards: t.street === "showdown" ? { ...(t.shownCards ?? {}) } : {},
    seats: t.seats.map((s, i) => ({
      index: i,
      occupied: s.playerId !== null,
      name: s.name,
      stack: s.stack,
      isBot: s.isBot,
      profile: s.profile,
      connected: s.connected,
      sittingOut: s.sittingOut,
      inHand: s.inHand,
      folded: s.folded,
      allIn: s.allIn,
      streetBet: s.streetBet, contributed: s.contributed,
      lastAction: s.lastAction,
      hole: i === viewerSeat || revealed.has(i) ? [...s.hole]
        : shown[i]?.length ? s.hole.map((c, k) => (shown[i].includes(k) ? c : null)) : null,
      holeCount: s.hole.length,
    })),
  };
}
