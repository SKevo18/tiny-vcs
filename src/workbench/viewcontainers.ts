import codiconCss from '@vscode/codicons/dist/codicon.css?raw';
import { activeViewIn, setLocationVisible, showView } from './layout';
import { showInputBox, showQuickPick } from './quickinput';
import {
    allViews,
    containerOf,
    containersIn,
    createCustomContainer,
    findContainer,
    isContainedView,
    LOCATION_LABELS,
    moveView,
    removeCustomContainer,
    setViewHidden,
    updateCustomContainer,
    VIEW_LOCATIONS,
    type ViewLocation,
    viewCustomization,
    viewPlacement,
} from './views';

let codiconNames: string[] | undefined;

/** Every codicon name of `@vscode/codicons`, aliases like `git-branch` included, sorted. */
function codicons(): string[] {
    codiconNames ??= [...new Set(Array.from(codiconCss.matchAll(/\.codicon-([a-z0-9-]+):before/g), (match) => match[1]))].toSorted();
    return codiconNames;
}

async function pickIcon(title: string, current?: string): Promise<string | undefined> {
    const items = codicons().map((name) => ({ label: name, icon: name, description: name === current ? 'current' : undefined }));
    const picked = await showQuickPick({ title, placeholder: 'Type to filter icons', items });
    return picked?.label;
}

async function pickLocation(): Promise<ViewLocation | undefined> {
    const picked = await showQuickPick({
        title: 'New View Container',
        placeholder: 'Select where the view container goes',
        items: VIEW_LOCATIONS.map((location) => ({ label: LOCATION_LABELS[location], location })),
    });
    return picked?.location;
}

const validateName = (value: string) => (value.trim() ? undefined : 'Enter a name for the view container');

/** Asks for a name, an icon and, unless given, a location, then creates an empty view container and shows it. */
export async function newViewContainer(location?: ViewLocation): Promise<void> {
    const title = await showInputBox({ title: 'New View Container', prompt: 'Name of the view container', placeholder: 'Name', validate: validateName });
    if (title === undefined) return;
    const icon = await pickIcon(`Icon for '${title.trim()}'`);
    if (icon === undefined) return;
    const target = location ?? (await pickLocation());
    if (!target) return;
    showView(createCustomContainer(title.trim(), icon, target));
}

export async function renameViewContainer(id: string): Promise<void> {
    const current = findContainer(id)?.title ?? '';
    const title = await showInputBox({ title: 'Rename View Container', value: current, valueSelection: [0, current.length], validate: validateName });
    if (title !== undefined) updateCustomContainer(id, { title: title.trim() });
}

export async function changeViewContainerIcon(id: string): Promise<void> {
    const container = findContainer(id);
    const icon = await pickIcon(`Icon for '${container?.title ?? ''}'`, container?.icon);
    if (icon !== undefined) updateCustomContainer(id, { icon });
}

/** Removes a custom container. Its views go home, and when it was showing, the next container of its location shows instead. */
export function removeViewContainer(id: string): void {
    const location = viewPlacement(id)?.location;
    const wasActive = location !== undefined && activeViewIn(location) === id;
    removeCustomContainer(id);
    if (!location || !wasActive) return;
    const next = containersIn(location).find((c) => !viewCustomization.isHidden(c.id));
    if (next) showView(next.id);
    else setLocationVisible(location, false);
}

/** Moves a contained view into `container`, shows it and reveals the container. */
export function addViewTo(id: string, container: string): void {
    if (containerOf(id) !== container) moveView(id, container);
    setViewHidden(id, false);
    showView(container);
}

/** Quick pick of every contained view, hidden ones too, grouped by home container. The picked one moves into `container`. */
export async function addViewPicker(container: string): Promise<void> {
    const home = (id: string) => findContainer(id)?.title ?? id;
    const candidates = allViews()
        .filter((v) => isContainedView(v.id) && (containerOf(v.id) !== container || viewCustomization.isHidden(v.id)))
        .toSorted((a, b) => home(a.group).localeCompare(home(b.group)));
    const picked = await showQuickPick({
        title: `Add View to '${home(container)}'`,
        placeholder: 'Select a view to add',
        matchOnDescription: true,
        items: candidates.map((v, index) => ({
            label: v.title,
            icon: v.icon,
            description: `${home(v.group)}${viewCustomization.isHidden(v.id) ? ' (hidden)' : ''}`,
            separator: candidates[index - 1]?.group === v.group ? undefined : home(v.group),
            id: v.id,
        })),
    });
    if (picked) addViewTo(picked.id, container);
}
