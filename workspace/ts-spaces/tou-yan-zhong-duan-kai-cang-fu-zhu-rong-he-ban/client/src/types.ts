import type { api, ApiRequest, ApiResponse } from "./api";

export type StateData = ApiResponse<typeof api, "getState">;
export type Monitor = StateData["monitors"][number];
export type Check = StateData["checks"][number];
export type Watch = StateData["watches"][number];
export type StartWatchArgs = ApiRequest<typeof api, "startWatch">;

export interface Snapshot {
  price: number | null;
  support: number | null;
  resistance: number | null;
  atrAbs: number | null;
}
