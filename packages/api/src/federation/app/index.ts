/** The app's side of groups across deployments: what a deployment does so its own members can use groups hosted elsewhere. */

export { createFederationApp, type FederationApp, type FederationAppOptions } from './routes.ts';
export { createMemoryFederationStore, type AddedGroupRow, type FederationStore } from './store.ts';
