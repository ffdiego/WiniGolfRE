// Mirror of simulator/src/Winigolf.Server/Protocol.cs: change both together.
export const PROTOCOL = 1;
export const MAX_PLAYERS = 6;
export const MAX_NAME = 18;
/** The connection was replaced by another tab: do not reconnect. */
export const CLOSE_REPLACED = 4001;
export const CLOSE_OUTDATED = 4002;
export const COURSE_COUNTS = [3, 6, 12, 18, 36];

export const COLORS: [hex: string, name: string][] = [
  ['#f5d362', 'amarelo'], ['#70c0ff', 'azul-claro'], ['#f98b97', 'rosa'], ['#a4e19a', 'verde'],
  ['#c39ff6', 'lilás'], ['#ffad6c', 'laranja'], ['#f8f9e9', 'branco'], ['#4fd8c9', 'turquesa'],
  ['#ff6b5e', 'vermelho'], ['#f58fd0', 'pink'], ['#5f7dff', 'azul'], ['#b98a5e', 'marrom'],
];

export type Point = [number, number, number];
/** From /courses.json. A wall is an edge whose neighbor is 0. */
export interface Course {
  id: number; name: string; par: number; start: Point; target: Point;
  surfaces: { points: Point[]; ids: number[]; neighbors: number[] }[];
}

export interface Profile { name: string; color: string }
export interface Settings { isPublic: boolean; courseCount: number; shuffled: boolean }
export type RoomStatus = 'waiting' | 'playing' | 'finished';
export interface RoomSummary { code: string; host: string; players: number; courseCount: number; status: RoomStatus }

export interface PlayerView {
  id: string; name: string; color: string; connected: boolean; left: boolean;
  x: number; y: number; z: number;
  strokes: number; captured: boolean; completed: boolean; scores: (number | null)[];
}
export interface MatchView {
  courses: number[]; hole: number; activeId: string; phase: 'aim' | 'shot' | 'settled'; turn: number;
  yaw: number; yawDelta: number; remainingMs: number | null; timedOut: boolean;
}
export interface RoomView {
  code: string; hostId: string; status: RoomStatus; settings: Settings; players: PlayerView[]; match: MatchView | null;
}
/** Trajectory decided by the server: x, y, z of every 20 ms step, one after the other. */
export interface ShotMessage {
  type: 'shot'; turn: number; playerId: string; path: number[]; bounces: number[]; nearMiss: number | null;
  outcome: 'captured' | 'stopped' | 'bounceLimit'; strokes: number; penalty: number;
  endVx: number; endVy: number;
  /** 0 to 100. */
  strength: number;
  elapsedMs: number;
}

export type ServerMessage =
  | { type: 'welcome'; protocol: number; playerId: string; token: string }
  | { type: 'rooms'; rooms: RoomSummary[] }
  | { type: 'room'; room: RoomView }
  | { type: 'left' }
  | { type: 'error'; message: string }
  | { type: 'aim'; turn: number; x: number; y: number }
  | ShotMessage;

export type ClientMessage =
  | { type: 'hello'; protocol: number; token: string | null; takeover: boolean; name: string; color: string }
  | { type: 'profile'; name: string; color: string }
  | { type: 'create' | 'settings'; settings: Settings }
  | { type: 'join'; code: string }
  | { type: 'leave' | 'start' | 'again' }
  | { type: 'aim' | 'shot'; turn: number; x: number; y: number };
