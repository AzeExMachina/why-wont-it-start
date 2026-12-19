// What the e2e tests expect of the wwis-net fixture set in fake mode (spec §6, §10, "Networks demo"), and where the page
// shows its map. The 3D layout is worked out from the recorded fixtures with the app's own pure functions, so a test
// finds a block where the camera puts it with the same maths the app uses (ADR-0014).
import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { layoutProject3d, MAP3D_FLOOR_GAP } from '../src/domain/layout3d';
import { groupProjects, toContainerInfo } from '../src/domain/projects';
import type { ContainerInfo, MapLayout3d } from '../src/domain/types';
import type { Point3d } from '../src/ui/mapScene3d';
import { MAP3D_BLOCK_HEIGHT } from '../src/ui/mapScene3d';
import { projectPicker } from './wwisDemo';

export const PROJECT = 'wwis-net';

/** The services in the order of the 3D layout's blocks (spec §7, "3D map layout", "Examples"). */
export const SERVICES_3D = ['cache', 'api', 'metrics', 'proxy', 'db', 'shop'];

/** FR-M12. */
export const NO_WEBGL = "The 3D view needs WebGL, which isn't available here, so the map is shown in 2D.";

/** The 3D layout of wwis-net, from the set's recorded `docker inspect`. */
export function recordedLayout3d(): MapLayout3d {
  const items = JSON.parse(
    readFileSync(new URL('../src/test/fixtures/wwis-net/inspect.json', import.meta.url), 'utf8'),
  ) as unknown[];
  const containers = items.map(toContainerInfo).filter((info): info is ContainerInfo => info !== null);
  const project = groupProjects(containers).find(({ name }) => name === PROJECT);
  if (project === undefined) throw new Error(`the wwis-net fixtures have no project named ${PROJECT}`);
  return layoutProject3d(project);
}

/** The centre of the top of a standing block (FR-M8): its first container runs. */
export function topOfStandingBlock(layout: MapLayout3d, service: string): Point3d {
  const block = layout.blocks.find((candidate) => candidate.service === service);
  if (block === undefined) throw new Error(`the 3D layout of ${PROJECT} has no block for ${service}`);
  return { x: block.x, y: block.level * MAP3D_FLOOR_GAP + MAP3D_BLOCK_HEIGHT, z: block.z };
}

/** Chooses wwis-net and opens its Map tab; gives the tab's panel. */
export async function openMap(page: Page): Promise<Locator> {
  await projectPicker(page).click();
  await page.getByRole('option', { name: new RegExp(`^${PROJECT}`) }).click();
  await page.getByRole('tab', { name: 'Map' }).click();
  return page.getByRole('tabpanel', { name: 'Map' });
}

/** The "Map view" switch (FR-M7) and one of its buttons. */
export const viewSwitch = (map: Locator): Locator => map.getByRole('group', { name: 'Map view' });
export const viewButton = (map: Locator, name: '2D' | '3D'): Locator =>
  viewSwitch(map).getByRole('button', { name, exact: true });

/** The list of the services on the map: the 2D map's buttons (FR-M1), or the 3D view's list (FR-M11). */
export const servicesList = (map: Locator): Locator => map.getByRole('list', { name: 'Services on the map' });

/** The button of a service in that list, named first with the service's name (FR-M3). */
export const serviceButton = (map: Locator, service: string): Locator =>
  servicesList(map).getByRole('button', { name: new RegExp(`^${service},`) });
