'use strict';
const $ = (id) => document.getElementById(id);
const PAGOS = ['Efectivo', 'Transferencia', 'Mercado Pago', 'Pendiente'];
const CATEGORIAS = [
  ['Bombillas', /^bombill/i],
  ['Yerbas', /^yerba /i],
  ['Mates', /mate|imperial|camionero|torpedo|perita|pampa/i],
];
const MAX_HISTORIAL = 40;

// ---------- Datos guardados en el celular ----------
const leer = (clave, defecto) => {
  try { return JSON.parse(localStorage.getItem('vendi.' + clave)) ?? defecto; } catch { return defecto; }
};
const guardar = (clave, valor) => localStorage.setItem('vendi.' + clave, JSON.stringify(valor));

let carrito = [];
let pago = '';
let descuento = null; // { porcentaje } o { monto }
let sinDescuento = new Set(); // Productos de la venta que quedan afuera del descuento.
let categoria = 'Todo';
let seleccionado = ''; // Producto tocado que todavía no se añadió.
let subiendo = false;
let ultimoError = '';

// ---------- Utilidades ----------
const pesos = (n) => '$' + Math.round(n).toLocaleString('es-AR');
const nuevoId = () => crypto.randomUUID();
const totalItem = (i) => i.cantidad * (i.precio + (i.grabado || 0));
const total = (items) => items.reduce((s, i) => s + totalItem(i), 0);

// ---------- Descuento ----------
const conDescuento = () => carrito.filter((i) => !sinDescuento.has(i));
// El grabado se paga aparte: el descuento nunca puede comerse más que el precio de los productos.
const topeDescuento = () => conDescuento().reduce((s, i) => s + i.cantidad * i.precio, 0);
function montoDescuento() {
  if (!descuento) return 0;
  const pedido = descuento.porcentaje ? Math.round(total(conDescuento()) * descuento.porcentaje / 100) : descuento.monto;
  return Math.min(pedido, topeDescuento());
}
const totalFinal = () => total(carrito) - montoDescuento();

// Reparte el descuento en los precios por unidad, sin centavos, para que la planilla sume el total exacto.
function repartir(items, elegidos, monto) {
  const base = elegidos.reduce((s, i) => s + i.cantidad * i.precio, 0);
  if (!monto || !base) return items.map((i) => ({ ...i }));
  let resto = monto;
  const filas = items.map((i) => {
    if (!elegidos.includes(i)) return { item: { ...i }, entra: false };
    const baja = Math.floor((monto * i.precio) / base);
    resto -= baja * i.cantidad;
    return { item: { ...i, precio: i.precio - baja }, entra: true };
  });
  while (resto > 0) {
    const posibles = filas.filter((f) => f.entra && f.item.precio > 0);
    const fila = posibles.find((f) => f.item.cantidad === 1 && f.item.precio >= resto)
      || posibles.reduce((a, b) => (b.item.precio > a.item.precio ? b : a));
    const baja = Math.min(resto, fila.item.precio);
    if (fila.item.cantidad === 1) fila.item.precio -= baja;
    else {
      // Los pesos que no se pueden dividir van a una sola unidad, en su propia fila.
      fila.item.cantidad--;
      filas.splice(filas.indexOf(fila) + 1, 0, { item: { ...fila.item, cantidad: 1, precio: fila.item.precio - baja }, entra: true });
    }
    resto -= baja;
  }
  return filas.map((f) => f.item);
}

const hoy = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
function el(etiqueta, props = {}, ...hijos) {
  const n = Object.assign(document.createElement(etiqueta), props);
  n.append(...hijos);
  return n;
}
let relojAviso;
function avisar(texto) {
  $('aviso').textContent = texto;
  $('aviso').classList.add('ver');
  clearTimeout(relojAviso);
  relojAviso = setTimeout(() => $('aviso').classList.remove('ver'), 3500);
}

// Lo que se vendió (o anuló) en este celular y la planilla todavía no sabe.
function pendientesDe(nombre) {
  let n = 0;
  const cola = leer('cola', []);
  const historial = leer('historial', []);
  const suma = (items) => items.filter((i) => i.producto === nombre).reduce((s, i) => s + i.cantidad, 0);
  for (const op of cola) {
    if (op.tipo === 'venta') n += suma(op.venta.items);
    else {
      const v = historial.find((h) => h.id === op.id);
      if (v) n -= suma(v.items);
    }
  }
  return n;
}
const quedan = (p) => p.quedan - pendientesDe(p.nombre);
const enCarrito = (nombre) => carrito.filter((i) => i.producto === nombre).reduce((s, i) => s + i.cantidad, 0);
const categoriaDe = (nombre) => (CATEGORIAS.find(([, re]) => re.test(nombre)) || ['Otros'])[0];

// ---------- Conexión con la planilla ----------
async function pedir(conexion, ops) {
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), 30000);
  try {
    // Sin encabezados propios: así Google acepta el pedido desde otra página.
    const r = await fetch(conexion.url, { method: 'POST', body: JSON.stringify({ clave: conexion.clave, ops }), signal: corte.signal });
    return JSON.parse(await r.text());
  } finally {
    clearTimeout(reloj);
  }
}

async function subir() {
  const conexion = leer('conexion', null);
  if (!conexion || subiendo) return;
  subiendo = true;
  pintarEstado();
  const enviadas = leer('cola', []);
  let quedaron = false;
  try {
    const r = await pedir(conexion, enviadas);
    if (!r.ok) {
      ultimoError = r.error === 'clave' ? 'La planilla no aceptó la clave.' : 'La planilla no pudo anotar ahora. Se reintenta solo.';
    } else {
      ultimoError = '';
      const errores = new Map(r.errores.map((e) => [e.op, e.mensaje]));
      const hechas = new Set(r.hechas);
      // Se vuelve a leer: pudo entrar otra venta mientras se subía.
      guardar('cola', leer('cola', [])
        .filter((op) => !hechas.has(op.op))
        .map((op) => (errores.has(op.op) ? { ...op, error: errores.get(op.op) } : op)));
      guardar('productos', r.productos);
      guardar('grabado', r.grabado);
      guardar('actualizado', Date.now());
      const mandadas = new Set(enviadas.map((op) => op.op));
      quedaron = leer('cola', []).some((op) => !mandadas.has(op.op));
    }
  } catch {
    ultimoError = navigator.onLine ? 'No pude llegar a la planilla. Se reintenta solo.' : '';
  }
  subiendo = false;
  pintar();
  if (quedaron) subir();
}

function encolar(op) {
  guardar('cola', [...leer('cola', []), { op: nuevoId(), ...op }]);
}

// ---------- Pantalla ----------
function pintar() {
  const conectado = !!leer('conexion', null);
  $('conectar').hidden = conectado;
  $('vender').hidden = !conectado;
  $('estado').hidden = !conectado;
  if (!conectado) { $('barra').hidden = true; return; }
  pintarEstado();
  pintarProductos();
  pintarBarra();
  if ($('d-historial').open) pintarHistorial();
}

function pintarEstado() {
  const cola = leer('cola', []);
  const n = cola.length;
  const mal = cola.some((op) => op.error) || ultimoError.includes('clave');
  const b = $('estado');
  b.className = n || mal ? 'espera' : '';
  b.textContent = mal ? 'Revisar' : subiendo && n ? 'Subiendo…' : n ? n + (navigator.onLine ? ' por subir' : ' sin subir') : navigator.onLine ? 'Al día' : 'Sin señal';
  b.setAttribute('aria-label', b.textContent + '. Ver ventas anotadas');
}

function pintarProductos() {
  const productos = leer('productos', []);
  const presentes = ['Todo', ...['Mates', 'Bombillas', 'Yerbas', 'Otros'].filter((c) => productos.some((p) => categoriaDe(p.nombre) === c))];
  $('categorias').replaceChildren(...presentes.map((c) => {
    const b = el('button', { type: 'button', textContent: c, onclick: () => { categoria = c; seleccionado = ''; pintarProductos(); } });
    b.setAttribute('aria-pressed', c === categoria);
    return b;
  }));
  $('productos').replaceChildren(...productos
    .filter((p) => categoria === 'Todo' || categoriaDe(p.nombre) === categoria)
    .map((p) => {
      const elegidos = enCarrito(p.nombre);
      const q = quedan(p) - elegidos;
      const nombre = p.nombre.trim();
      const precio = el('span', { className: 'pie' }, el('span', { textContent: pesos(p.precio) }), el('span', { textContent: 'quedan ' + q, className: q <= 2 ? 'poco' : '' }));
      const activo = seleccionado === p.nombre;
      const caja = el('div', { className: 'prod' + (elegidos ? ' elegido' : activo ? ' activo' : '') });
      if (elegidos) {
        const menos = el('button', { type: 'button', textContent: '−', onclick: () => sacar(p.nombre) });
        menos.setAttribute('aria-label', 'Sacar un ' + nombre);
        const mas = el('button', { type: 'button', textContent: '+', onclick: () => agregar(p) });
        mas.setAttribute('aria-label', 'Sumar un ' + nombre);
        caja.append(el('div', { className: 'nombre', textContent: nombre }),
          el('div', { className: 'pie cuenta' }, menos, el('b', { textContent: elegidos }), mas));
        return caja;
      }
      // Tocar un producto solo lo selecciona: se suma recién con "Añadir uno".
      const tocar = el('button', { type: 'button', className: 'tocar', onclick: () => { seleccionado = activo ? '' : p.nombre; pintarProductos(); } },
        el('span', { className: 'nombre', textContent: nombre }));
      tocar.setAttribute('aria-expanded', activo);
      caja.append(tocar);
      if (activo) {
        const sumar = el('button', { type: 'button', className: 'sumar', textContent: 'Añadir uno', onclick: () => agregar(p) });
        sumar.setAttribute('aria-label', 'Añadir un ' + nombre);
        caja.append(sumar);
      } else tocar.append(precio);
      return caja;
    }));
}

function pintarBarra() {
  const n = carrito.reduce((s, i) => s + i.cantidad, 0);
  $('barra').hidden = !n;
  if (!n) limpiarDescuento();
  $('vaciar').textContent = 'Vaciar';
  $('abrir').textContent = `Ver venta (${n}) · ${pesos(totalFinal())}`;
}

function agregar(p) {
  seleccionado = '';
  const igual = carrito.find((i) => i.producto === p.nombre && !i.grabado);
  if (igual) igual.cantidad++;
  else carrito.push({ producto: p.nombre, detalle: '', cantidad: 1, precio: p.precio, grabado: 0 });
  pintarProductos();
  pintarBarra();
}

function sacar(nombre) {
  // Primero se sacan los que no llevan grabado.
  const item = carrito.find((i) => i.producto === nombre && !i.grabado) || carrito.find((i) => i.producto === nombre);
  if (!item) return;
  item.cantidad--;
  if (!item.cantidad) carrito = carrito.filter((i) => i !== item);
  pintarProductos();
  pintarBarra();
}

function vaciar() {
  if ($('vaciar').textContent === 'Vaciar') {
    $('vaciar').textContent = '¿Seguro?';
    return;
  }
  carrito = [];
  limpiarDescuento();
  pintarProductos();
  pintarBarra();
}

function pintarVenta() {
  const productos = leer('productos', []);
  const grabado = leer('grabado', 10000);
  $('items').replaceChildren(...carrito.map((i) => {
    const nombre = i.producto.trim();
    const p = productos.find((x) => x.nombre === i.producto);
    const cambiar = (d) => {
      i.cantidad += d;
      if (!i.cantidad) carrito = carrito.filter((x) => x !== i);
      pintarProductos();
      pintarBarra();
      if (carrito.length) pintarVenta(); else $('d-venta').close();
    };
    const boton = (texto, ayuda, d) => {
      const b = el('button', { type: 'button', textContent: texto, onclick: () => cambiar(d) });
      b.setAttribute('aria-label', ayuda + ' ' + nombre);
      return b;
    };
    const precio = el('input', { inputMode: 'numeric', value: i.precio.toLocaleString('es-AR'), onfocus() { this.select(); } });
    precio.setAttribute('aria-label', 'Precio por unidad de ' + nombre);
    precio.oninput = () => {
      i.precio = Number(precio.value.replace(/\D/g, '').slice(0, 9));
      pintarTotales();
    };
    precio.onblur = () => { precio.value = i.precio.toLocaleString('es-AR'); };
    const tilde = el('input', { type: 'checkbox', checked: !!i.grabado, onchange() { i.grabado = this.checked ? grabado : 0; pintarTotales(); } });
    const caja = el('div', { className: 'item' }, el('b', { textContent: nombre }),
      el('div', { className: 'fila' }, boton('−', 'Sacar un', -1), el('span', { className: 'n', textContent: i.cantidad }), boton('+', 'Sumar un', 1), precio));
    if (categoriaDe(nombre) !== 'Yerbas') caja.append(el('label', { className: 'tilde' }, tilde, `Con grabado (+${pesos(grabado)} cada uno)`));
    if (p && quedan(p) < enCarrito(i.producto)) {
      caja.append(el('p', { className: 'ojo', textContent: `Según la planilla quedan ${quedan(p)}. Se anota igual, pero revisá el stock.` }));
    }
    return caja;
  }));
  $('pagos').replaceChildren(...PAGOS.map((f) => {
    const b = el('button', { type: 'button', textContent: f, onclick: () => { pago = pago === f ? '' : f; pintarVenta(); } });
    b.setAttribute('aria-pressed', pago === f);
    return b;
  }));
  pintarTotales();
}

function pintarTotales() {
  $('guardar').textContent = 'Guardar venta · ' + pesos(totalFinal());
  pintarDescuento();
  pintarBarra();
}

function limpiarDescuento() {
  descuento = null;
  sinDescuento = new Set();
  $('ajustes').open = false;
}

function pintarDescuento() {
  const monto = montoDescuento();
  const base = total(conDescuento());
  $('t-ajustes').textContent = monto ? 'Ajustes ✓' : 'Ajustes';
  $('porcentajes').replaceChildren(...[5, 10, 15].map((n) => {
    const b = el('button', { type: 'button', onclick: () => { descuento = descuento?.porcentaje === n ? null : { porcentaje: n }; pintarTotales(); } },
      el('b', { textContent: n + '%' }), el('span', { textContent: '−' + pesos(Math.min(Math.round(base * n / 100), topeDescuento())) }));
    b.setAttribute('aria-pressed', descuento?.porcentaje === n);
    return b;
  }));
  // No se pisa el campo que se está escribiendo.
  if (document.activeElement !== $('d-monto')) $('d-monto').value = monto ? monto.toLocaleString('es-AR') : '';
  if (document.activeElement !== $('d-total')) $('d-total').value = monto ? totalFinal().toLocaleString('es-AR') : '';
  $('d-resumen').textContent = monto ? `${pesos(total(carrito))} − ${pesos(monto)} = ${pesos(totalFinal())}` : 'Sin descuento';
  $('d-productos').hidden = carrito.length < 2;
  $('d-lista').replaceChildren(...carrito.map((i) => el('label', { className: 'tilde' },
    el('input', { type: 'checkbox', checked: !sinDescuento.has(i), onchange() {
      if (this.checked) sinDescuento.delete(i); else sinDescuento.add(i);
      pintarTotales();
    } }), `${i.cantidad} ${i.producto.trim()}`)));
}

function escribirDescuento(monto) {
  descuento = monto > 0 ? { monto } : null;
  pintarTotales();
}
const numero = (campo) => Number(campo.value.replace(/\D/g, '').slice(0, 9));

function guardarVenta() {
  if (!carrito.length) return;
  const rebaja = montoDescuento();
  const notas = [$('v-nota').value.trim()];
  if (rebaja) notas.unshift(`Descuento de ${pesos(rebaja)} (la venta pasó de ${pesos(total(carrito))} a ${pesos(totalFinal())})`);
  const venta = {
    id: nuevoId(), fecha: hoy(), items: repartir(carrito, conDescuento(), rebaja), pago,
    cliente: $('v-cliente').value.trim(), tipoCliente: $('v-empresa').checked ? 'Empresa' : 'Particular', nota: notas.filter(Boolean).join('. '),
  };
  try {
    encolar({ tipo: 'venta', venta });
  } catch {
    avisar('El celular no tiene lugar para guardar la venta. Anotala aparte.');
    return;
  }
  guardar('historial', [{ id: venta.id, hora: Date.now(), items: venta.items, cliente: venta.cliente, pago }, ...leer('historial', [])].slice(0, MAX_HISTORIAL));
  carrito = [];
  limpiarDescuento();
  pago = '';
  $('v-cliente').value = $('v-nota').value = '';
  $('v-empresa').checked = $('mas').open = false;
  $('d-venta').close();
  avisar(navigator.onLine ? 'Venta guardada' : 'Venta guardada en el celular. Se sube cuando haya señal.');
  pintar();
  subir();
}

// Junta las filas que el descuento haya separado.
function resumir(items) {
  const cuenta = new Map();
  for (const i of items) {
    const nombre = i.producto.trim() + (i.grabado ? ' con grabado' : '');
    cuenta.set(nombre, (cuenta.get(nombre) || 0) + i.cantidad);
  }
  return [...cuenta].map(([nombre, n]) => `${n} ${nombre}`).join(', ');
}

function pintarHistorial() {
  const cola = leer('cola', []);
  const cuando = leer('actualizado', 0);
  const fecha = (t) => new Date(t).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  $('h-estado').textContent = ultimoError || (cuando ? 'Stock actualizado el ' + fecha(cuando) + '.' : '');
  const historial = leer('historial', []);
  $('historial').replaceChildren(...(historial.length ? historial.map((v) => {
    const op = cola.find((o) => o.tipo === 'venta' && o.venta.id === v.id);
    const estado = v.anulada ? 'Anulada' : op?.error ? 'No se pudo anotar: ' + op.error : op ? 'Falta subir' : 'En la planilla';
    const fila = el('div', { className: 'reg' }, el('div', {},
      el('p', { textContent: resumir(v.items) }),
      el('small', { className: op?.error && !v.anulada ? 'mal' : '', textContent: [pesos(total(v.items)), v.cliente, v.pago, fecha(v.hora), estado].filter(Boolean).join(' · ') })));
    if (!v.anulada) fila.append(el('button', { type: 'button', textContent: 'Anular', onclick: function () { anular(v.id, this); } }));
    return fila;
  }) : [el('p', { className: 'vacio', textContent: 'Todavía no anotaste ventas desde este celular.' })]));
}

function anular(id, boton) {
  if (!boton.dataset.seguro) {
    boton.dataset.seguro = '1';
    boton.textContent = '¿Seguro?';
    return;
  }
  // La venta queda en la cola aunque falte subir: si ya había llegado, la anulación la borra.
  encolar({ tipo: 'anular', id });
  guardar('historial', leer('historial', []).map((v) => (v.id === id ? { ...v, anulada: true } : v)));
  // Si la planilla la había rechazado, no hace falta insistir.
  guardar('cola', leer('cola', []).filter((o) => !(o.tipo === 'venta' && o.venta.id === id && o.error)));
  pintar();
  subir();
}

// ---------- Conectar ----------
const codificar = (c) => btoa(JSON.stringify(c)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function decodificar(texto) {
  const m = texto.match(/#c=([\w-]+)/);
  if (!m) return null;
  try { return JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; }
}

function revisarLink() {
  const con = decodificar($('c-url').value);
  $('l-clave').hidden = !!con;
}

async function conectar(e) {
  e.preventDefault();
  const con = decodificar($('c-url').value) || { url: $('c-url').value.trim(), clave: $('c-clave').value.trim() };
  const error = (t) => { $('c-error').textContent = t; };
  error('');
  if (!/^https:\/\/script\.google\.com\/[\w./-]+\/exec$/.test(con.url)) return error('El link tiene que empezar con https://script.google.com y terminar en /exec.');
  $('c-ok').disabled = true;
  $('c-ok').textContent = 'Conectando…';
  try {
    const r = await pedir(con, []);
    if (r.error === 'clave') error('La clave no coincide. Copiala de nuevo del código.');
    else if (!r.ok) error('La planilla respondió con un problema: ' + (r.mensaje || r.error));
    else {
      guardar('conexion', con);
      guardar('productos', r.productos);
      guardar('grabado', r.grabado);
      guardar('actualizado', Date.now());
      history.replaceState(null, '', location.pathname);
      navigator.storage?.persist?.();
      pintar();
    }
  } catch {
    error(navigator.onLine ? 'No pude conectar. Revisá el link y que al publicar el código hayas elegido acceso para cualquier persona.' : 'Para conectar por primera vez hace falta internet.');
  }
  $('c-ok').disabled = false;
  $('c-ok').textContent = 'Conectar';
}

async function compartir() {
  const link = location.origin + location.pathname + '#c=' + codificar(leer('conexion', null));
  try {
    if (navigator.share) await navigator.share({ title: 'Vendí · La Parecita', url: link });
    else {
      await navigator.clipboard.writeText(link);
      $('h-aviso').textContent = 'Link copiado. Mandáselo solo a quien vaya a anotar ventas.';
    }
  } catch (err) {
    if (err.name !== 'AbortError') $('h-aviso').textContent = 'No pude compartir el link desde este celular.';
  }
}

// ---------- Arranque ----------
$('form-conectar').addEventListener('submit', conectar);
$('c-url').addEventListener('input', revisarLink);
$('abrir').onclick = () => { $('ajustes').open = false; pintarVenta(); $('d-venta').showModal(); };
$('vaciar').onclick = vaciar;
$('d-monto').oninput = () => escribirDescuento(numero($('d-monto')));
$('d-total').oninput = () => {
  const queda = numero($('d-total'));
  escribirDescuento(queda ? total(carrito) - queda : 0);
};
$('d-monto').onblur = $('d-total').onblur = () => setTimeout(pintarDescuento);
$('guardar').onclick = guardarVenta;
$('estado').onclick = () => { pintarHistorial(); $('h-aviso').textContent = ''; $('d-historial').showModal(); };
$('actualizar').onclick = () => subir();
$('compartir').onclick = compartir;
document.querySelectorAll('[data-cerrar]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });

if (decodificar(location.hash)) { $('c-url').value = location.href; revisarLink(); }
pintar();
subir();
window.addEventListener('online', subir);
window.addEventListener('offline', pintarEstado);
document.addEventListener('visibilitychange', () => { if (!document.hidden) subir(); });
setInterval(() => { if (!document.hidden && leer('cola', []).length) subir(); }, 30000);
if ('serviceWorker' in navigator) {
  const habiaVersion = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js');
  // Cuando llega una versión nueva se recarga sola, salvo que haya una venta a medio cargar.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (habiaVersion && !carrito.length && !document.querySelector('dialog[open]')) location.reload();
  });
}
