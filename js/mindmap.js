// Carte mentale radiale en SVG : le nom du projet au centre, les branches rayonnent vers l'extérieur
// et se subdivisent en s'éloignant du centre.
export const ROOT_ID = "__root__";

const NS = "http://www.w3.org/2000/svg";
const HUES = [205, 150, 30, 285, 350, 175, 55, 240];
const FAMILY = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const FONT = `13px ${FAMILY}`;
const ROOT_FONT = `700 15px ${FAMILY}`;

function svgEl(tag, attrs = {}, text) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text !== undefined) node.textContent = text;
    return node;
}

let ctx = null;
function measure(text, font) {
    ctx ??= document.createElement("canvas").getContext("2d");
    ctx.font = font;
    return ctx.measureText(text).width;
}

function ellipsize(text, max) {
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

const radialExt = (it, a) => Math.abs(Math.cos(a)) * it.w + Math.abs(Math.sin(a)) * it.h + (it.hasChildren ? 20 : 0);
const tangentExt = (it, a) => Math.abs(Math.sin(a)) * it.w + Math.abs(Math.cos(a)) * it.h;

/**
 * Dessine la carte dans `container` et renvoie { svg, width, height } (taille naturelle en pixels).
 *  - getChildren(id|null) : enfants triés d'un nœud (null = racine du projet)
 *  - describe(node)       : { kind: "branch"|"link", label, icon, title, locked, href }
 *  - isCollapsed(id)      : branche repliée ?
 *  - onToggle(id) / onSelect(id) / onOpen(id)
 */
export function renderMindMap({ container, rootLabel, getChildren, describe, isCollapsed, onToggle, onSelect, onOpen, selectedId }) {
    // ---------- 1. Arbre visible ----------
    const rootText = ellipsize(rootLabel, 40);
    const root = {
        id: ROOT_ID, kind: "root", depth: 0, hue: 215, children: [], parent: null,
        text: rootText, w: measure(rootText, ROOT_FONT) + 44, h: 44, hasChildren: false,
    };

    const build = (parent, parentKey, depth) => {
        getChildren(parentKey).forEach((child, i) => {
            const d = describe(child);
            const text = ellipsize(`${d.icon} ${d.label}`, 32);
            const item = {
                id: child.id, kind: d.kind, depth, parent, children: [], locked: !!d.locked, href: d.href,
                title: d.title || d.label,
                hue: depth === 1 ? HUES[i % HUES.length] : parent.hue,
                text, w: measure(text, FONT) + 26, h: 30, hasChildren: false, collapsed: false,
            };
            if (d.kind === "branch") {
                const kids = getChildren(child.id);
                item.hasChildren = kids.length > 0;
                item.collapsed = isCollapsed(child.id);
                if (item.hasChildren && !item.collapsed) build(item, child.id, depth + 1);
            }
            parent.children.push(item);
        });
    };
    build(root, null, 1);

    // ---------- 2. Angles : chaque nœud reçoit un secteur proportionnel à ses feuilles ----------
    const weight = (n) => (n.weight = n.children.length ? n.children.reduce((s, c) => s + weight(c), 0) : 1);
    weight(root);

    const assign = (n, a0, a1) => {
        n.a0 = a0;
        n.a1 = a1;
        n.angle = (a0 + a1) / 2;
        let a = a0;
        for (const c of n.children) {
            const span = ((a1 - a0) * c.weight) / n.weight;
            assign(c, a, a + span);
            a += span;
        }
    };
    const count = root.children.length;
    if (count >= 3) assign(root, -Math.PI / 2, (3 * Math.PI) / 2);
    else {
        const span = count === 1 ? Math.PI * 0.9 : Math.PI * 1.6;
        assign(root, -span / 2, span / 2);
    }

    // ---------- 3. Rayons : chaque niveau est assez éloigné pour que rien ne se chevauche ----------
    const levels = [];
    const collect = (n) => {
        (levels[n.depth] ??= []).push(n);
        n.children.forEach(collect);
    };
    collect(root);

    const radius = [0];
    for (let d = 1; d < levels.length; d++) {
        let r = radius[d - 1] + 60;
        for (const it of levels[d]) {
            const radialGap = (radialExt(it.parent, it.angle) + radialExt(it, it.angle)) / 2 + 34;
            r = Math.max(r, radius[d - 1] + radialGap);
            r = Math.max(r, (tangentExt(it, it.angle) + 16) / Math.max(it.a1 - it.a0, 0.05));
        }
        radius[d] = r;
    }

    let minX = 0, minY = 0, maxX = 0, maxY = 0;
    const each = (n) => {
        const r = radius[n.depth];
        n.x = r * Math.cos(n.angle ?? 0);
        n.y = r * Math.sin(n.angle ?? 0);
        minX = Math.min(minX, n.x - n.w / 2 - 20);
        maxX = Math.max(maxX, n.x + n.w / 2 + 20);
        minY = Math.min(minY, n.y - n.h / 2 - 20);
        maxY = Math.max(maxY, n.y + n.h / 2 + 20);
        n.children.forEach(each);
    };
    each(root);

    const margin = 24;
    const width = Math.ceil(maxX - minX + margin * 2);
    const height = Math.ceil(maxY - minY + margin * 2);

    // ---------- 4. Dessin ----------
    const svg = svgEl("svg", {
        class: "mm-svg",
        xmlns: NS,
        viewBox: `${minX - margin} ${minY - margin} ${width} ${height}`,
        width,
        height,
        role: "group",
        "aria-label": "Carte mentale du projet",
    });
    const edges = svgEl("g");
    const nodesLayer = svgEl("g");
    svg.append(edges, nodesLayer);

    const drawEdges = (p) => {
        for (const it of p.children) {
            const rp = radius[p.depth];
            const rc = radius[it.depth];
            const rm = (rp + rc) / 2;
            const pa = p.depth === 0 ? it.angle : p.angle;
            const d =
                `M ${p.x} ${p.y} C ${rm * Math.cos(pa)} ${rm * Math.sin(pa)}, ` +
                `${rm * Math.cos(it.angle)} ${rm * Math.sin(it.angle)}, ${it.x} ${it.y}`;
            edges.append(svgEl("path", { class: "mm-edge", d, style: `--hue:${it.hue}` }));
            drawEdges(it);
        }
    };
    drawEdges(root);

    const drawNode = (it) => {
        const isRoot = it.kind === "root";
        const classes = ["mm-node", isRoot ? "mm-root" : it.kind === "branch" ? "mm-branch" : "mm-link"];
        if (it.locked) classes.push("mm-locked");
        if (it.id === selectedId) classes.push("mm-selected");

        const g = svgEl("g", {
            class: classes.join(" "),
            transform: `translate(${it.x},${it.y})`,
            style: `--hue:${it.hue}`,
            tabindex: 0,
            role: "button",
            "aria-label": it.title || it.text,
        });
        g.append(svgEl("title", {}, it.title || it.text));
        g.append(svgEl("rect", { x: -it.w / 2, y: -it.h / 2, width: it.w, height: it.h, rx: it.h / 2 }));
        g.append(svgEl("text", { class: "mm-label", x: 0, y: 1, style: isRoot ? "font-size:15px;font-weight:700" : "" }, it.text));

        g.addEventListener("click", () => onSelect(it.id));
        g.addEventListener("dblclick", () => (it.kind === "link" ? onOpen(it.id) : onToggle(it.id)));
        g.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(it.id);
            }
        });
        nodesLayer.append(g);

        if (it.kind === "branch" && it.hasChildren) {
            const dist = radialExt(it, it.angle) / 2 - 2;
            const t = svgEl("g", {
                class: "mm-toggle",
                transform: `translate(${it.x + Math.cos(it.angle) * dist},${it.y + Math.sin(it.angle) * dist})`,
                style: `--hue:${it.hue}`,
                role: "button",
                tabindex: 0,
                "aria-label": it.collapsed ? "Déplier" : "Replier",
            });
            t.append(svgEl("circle", { r: 9 }));
            t.append(svgEl("text", { x: 0, y: 1, class: "mm-label" }, it.collapsed ? "+" : "−"));
            t.addEventListener("click", (e) => {
                e.stopPropagation();
                onToggle(it.id);
            });
            t.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onToggle(it.id);
                }
            });
            nodesLayer.append(t);
        }
        it.children.forEach(drawNode);
    };
    drawNode(root);

    container.replaceChildren(svg);
    return { svg, width, height };
}
