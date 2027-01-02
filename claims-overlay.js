/* Pagrysha: public territory overlay for the Squaremap frontend. */
export function worldKey(value) {
  if (typeof value !== 'string') return '';
  const key = value.toLowerCase().replace(/^minecraft:/, '');
  return ({world: 'overworld', nether: 'the_nether', world_nether: 'the_nether',
    end: 'the_end', world_the_end: 'the_end'})[key] || key;
}

export function parseClaims(data) {
  if (!data || !Array.isArray(data.claims) || data.claims.length > 20000 ||
      typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt))) {
    throw new Error('Invalid claims snapshot');
  }
  const ids = new Set();
  return data.claims.map(raw => {
    const {id, owner, world, x1, z1, x2, z2} = raw || {};
    const key = worldKey(world);
    if (!(/^[1-9][0-9]{0,15}$/.test(String(id))) ||
        typeof owner !== 'string' || owner.length < 1 || owner.length > 64 ||
        /[\u0000-\u001f\u007f]/.test(owner) ||
        !/^[a-z0-9_:-]{1,64}$/.test(key) ||
        ![x1,z1,x2,z2].every(n => Number.isSafeInteger(n) && Math.abs(n) <= 30000000) ||
        x1 > x2 || z1 > z2 || ids.has(String(id))) {
      throw new Error('Invalid claim');
    }
    ids.add(String(id));
    return {id: String(id), owner, world: key, x1, z1, x2, z2};
  }).sort((a,b) => a.id.length - b.id.length || a.id.localeCompare(b.id));
}

export function claimBounds(claim, project) {
  // A block occupies [x, x+1) and [z, z+1); both saved corners are inclusive.
  return [project(claim.x1, claim.z1), project(claim.x2 + 1, claim.z2 + 1)];
}

export function installClaims({ L, map, project, getApi, control, getSidebar }) {
  const group = L.layerGroup();
  group.id = 'pagrysha_claims';
  group.order = 1;
  let currentWorld = '', claims = null, signature = null, pending = false;
  let ready = false, status, info;
  const paths = new Map();
  let pane, renderer;
  const style = { color: '#47da57', weight: 1.5, opacity: .9, fillColor: '#30bd44',
    fillOpacity: .19, lineJoin:'miter', bubblingMouseEvents: false };
  const hoverStyle = { color: '#9afc9c', weight: 2, opacity: 1, fillOpacity: .32 };

  function init() {
    if (ready) return;
    ready = true;
    pane = map.createPane('pagrysha-claims');
    pane.style.zIndex = '410';
    renderer = L.canvas({ pane: 'pagrysha-claims', padding: .3 });
    control().addOverlay('Приваты', group, false);
    const sidebar = getSidebar();
    if (sidebar) {
      info = document.createElement('fieldset');
      info.id = 'pagrysha-claims-info';
      const legend = document.createElement('legend');
      legend.textContent = 'Приваты';
      status = document.createElement('div');
      status.style.cssText = 'padding:4px 10px 12px;color:#ddd;white-space:normal;overflow-wrap:anywhere';
      status.setAttribute('role','status');
      info.style.margin = '10px 0 0';
      info.append(legend, status);
      sidebar.append(info);
    }
    updateStatus();
    map.on('overlayadd overlayremove', e => {
      if (e.layer === group) updateStatus();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
    setInterval(() => { if (!document.hidden) refresh(); }, 10000);
  }

  function updateStatus() {
    if (!status) return;
    if (claims === null) status.textContent = pending ? 'Загрузка территорий…' : 'Данные приватов недоступны.';
    else if (!map.hasLayer(group)) status.textContent = 'Слой скрыт. Включите «Приваты» в меню слоёв.';
    else {
      const count = claims.filter(c => c.world === currentWorld).length;
      status.textContent = count ? 'Территорий: ' + count + '. Нажмите на участок, чтобы узнать владельца.' : 'В этом мире пока нет приватов.';
    }
  }

  function makePopup(c) {
    const content = document.createElement('div');
    content.style.cssText = 'min-width:145px;font:13px/1.5 Arial,sans-serif';
    const title = document.createElement('strong');
    title.textContent = 'Приват #' + c.id;
    title.style.cssText = 'display:block;font-size:15px;margin-bottom:4px;color:#1b7133';
    const owner = document.createElement('div');
    owner.textContent = 'Владелец: ' + c.owner;
    const size = document.createElement('div');
    size.textContent = 'Размер: ' + (c.x2 - c.x1 + 1) + ' × ' + (c.z2 - c.z1 + 1);
    const coords = document.createElement('div');
    coords.style.cssText = 'margin-top:5px;color:#555;font-size:11px;white-space:normal';
    coords.textContent = 'X: ' + c.x1 + '…' + c.x2 + ', Z: ' + c.z1 + '…' + c.z2;
    content.append(title, owner, size, coords);
    return content;
  }

  function makePath(c) {
    const path = L.rectangle(claimBounds(c, project), {...style, renderer});
    const label = document.createElement('span');
    label.textContent = c.owner + ' · #' + c.id;
    path.bindTooltip(label, { direction:'top', sticky:true, opacity:.95 });
    path.bindPopup(() => makePopup(c), { closeButton:true, maxWidth:260, className:'pagrysha-claim-popup' });
    path.on('mouseover', () => path.setStyle(hoverStyle));
    path.on('mouseout', () => path.setStyle(style));
    path.on('popupopen', () => path.closeTooltip());
    return path;
  }

  function render() {
    if (!ready) return;
    const present = new Set();
    if (currentWorld && claims) for (const c of claims) {
      if (c.world !== currentWorld) continue;
      const key = JSON.stringify(c);
      present.add(key);
      if (!paths.has(key)) {
        const path = makePath(c);
        paths.set(key, path);
        group.addLayer(path);
      }
    }
    for (const [key,path] of paths) {
      if (!present.has(key)) {
        group.removeLayer(path);
        paths.delete(key);
      }
    }
    updateStatus();
  }

  async function refresh() {
    if (!ready || pending) return;
    const api = getApi();
    if (!api) { claims=null; signature=null; render(); return; }
    pending = true;
    updateStatus();
    try {
      const response = await fetch(new URL('claims.json', api), {
        cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer',
        signal:AbortSignal.timeout(6000)
      });
      if (!response.ok) throw new Error('Claims unavailable');
      const list = parseClaims(await response.json());
      const mark = JSON.stringify(list);
      if (mark !== signature) {
        signature = mark;
        claims = list;
        render();
      }
    } catch {
      claims = null;
      signature = null;
      render();
    } finally { pending = false; updateStatus(); }
  }

  return {
    clearWorld() { currentWorld = ''; render(); },
    showWorld(world) { init(); currentWorld = worldKey(world); render(); if (claims === null) refresh(); }
  };
}
