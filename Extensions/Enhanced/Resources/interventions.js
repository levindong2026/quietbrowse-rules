// Every executable intervention is authored and shipped with the extension, never supplied by rule data.
export const interventionIDs = new Set(['media-controls', 'unlock-scroll', 'close-details']);
export function applyIntervention(id, node, write) {
    if (id === 'media-controls') {
        if (node.tagName !== 'VIDEO' && node.tagName !== 'AUDIO') return;
        write(node, 'property:controls', () => node.controls, value => { node.controls = value; }, true);
    } else if (id === 'unlock-scroll') {
        for (const name of ['overflow', 'overflow-x', 'overflow-y']) {
            write(node, 'style:' + name, () => [node.style.getPropertyValue(name), node.style.getPropertyPriority(name)],
                value => { if (value[0]) node.style.setProperty(name, value[0], value[1]); else node.style.removeProperty(name); }, ['auto', 'important']);
        }
    } else if (id === 'close-details') {
        if (node.tagName === 'DETAILS') write(node, 'property:open', () => node.open, value => { node.open = value; }, false);
    }
}
