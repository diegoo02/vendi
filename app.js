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
let cuotas = 1;
let ceroConfirmado = false; // Ya avisó que hay productos en $0 y se quiso seguir igual.

// ---------- Utilidades ----------
const pesos = (n) => '$' + Math.round(n).toLocaleString('es-AR');
const nuevoId = () => crypto.randomUUID();
const numero = (campo) => Number(campo.value.replace(/\D/g, '').slice(0, 9));
const fechaCorta = (iso) => iso.split('-').reverse().join('/');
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

// ---------- Pagos pendientes ----------
// Lo que se debe viaja en la columna "Forma de pago", escrito para que también se entienda en la planilla.
// El código de la planilla lee este mismo texto: si cambia acá, cambia allá.
const textoDeuda = ({ debe, cuotas: n, cuota, cuando }) => [
  'Pendiente: debe ' + pesos(debe), n > 1 && `${n} cuotas de ${pesos(cuota)}`, cuando && 'paga el ' + cuando,
].filter(Boolean).join(' · ');

function deudaDeLaVenta() {
  const final = totalFinal();
  return { debe: final - numero($('p-dado')), cuotas, cuota: Math.ceil(final / cuotas), cuando: $('p-cuando').value && fechaCorta($('p-cuando').value) };
}

// La lista de la planilla más lo que este celular todavía no subió.
function cuentas() {
  let lista = leer('pendientes', []).map((c) => ({ ...c }));
  for (const op of leer('cola', [])) {
    if (op.tipo === 'venta' && op.deuda) lista.push({ id: op.venta.id, cliente: op.venta.cliente, fecha: fechaCorta(op.venta.fecha), detalle: resumir(op.venta.items), total: total(op.venta.items), ...op.deuda });
    if (op.tipo === 'anular') lista = lista.filter((c) => c.id !== op.id);
    if (op.tipo === 'pagar' && !op.error) {
      const cuenta = lista.find((c) => c.id === op.id);
      if (cuenta) { cuenta.debe -= op.monto; cuenta.cuando = ''; }
    }
  }
  return lista.filter((c) => c.debe > 0);
}

// ---------- Colores ----------
// Salen del detalle de Stock: "Turquesa x2, Lila x1" o "4 cuadradas, 2 redondas".
function colores(detalle) {
  const conX = [...detalle.matchAll(/([a-záéíóúñ][a-záéíóúñ ]*?) x\d+/gi)].map((m) => m[1]);
  const conNumero = [...detalle.matchAll(/(?:^|, )\d+ ([a-záéíóúñ]{4,})/gi)].map((m) => m[1]);
  const lista = conX.length ? conX : conNumero;
  return lista.length > 1 ? lista : [];
}

// ---------- Venta a medio cargar ----------
const HORAS_BORRADOR = 12;
function guardarBorrador() {
  if (!carrito.length) { localStorage.removeItem('vendi.borrador'); return; }
  guardar('borrador', {
    hora: Date.now(), carrito, pago, descuento, cuotas, afuera: carrito.flatMap((i, n) => (sinDescuento.has(i) ? [n] : [])),
    campos: Object.fromEntries(['v-cliente', 'v-nota', 'p-dado', 'p-cuando'].map((c) => [c, $(c).value])), empresa: $('v-empresa').checked,
  });
}
function recuperarBorrador() {
  const b = leer('borrador', null);
  if (!b || Date.now() - b.hora > HORAS_BORRADOR * 3600000) return;
  ({ carrito, pago, descuento, cuotas } = b);
  sinDescuento = new Set(b.afuera.map((n) => carrito[n]));
  for (const [campo, valor] of Object.entries(b.campos)) $(campo).value = valor;
  $('v-empresa').checked = b.empresa;
}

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
      // Una venta rechazada nunca descontó stock: anularla no lo devuelve.
      if (v && !v.rechazada) n -= suma(v.items);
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
      // Anular una venta que la planilla nunca anotó puede dar error: no hay nada para revisar.
      const rechazadas = new Set(leer('historial', []).filter((v) => v.rechazada).map((v) => v.id));
      for (const op of enviadas) if (op.tipo === 'anular' && errores.has(op.op) && rechazadas.has(op.id)) hechas.add(op.op);
      // Se vuelve a leer: pudo entrar otra venta mientras se subía.
      guardar('cola', leer('cola', [])
        .filter((op) => !hechas.has(op.op))
        .map((op) => (errores.has(op.op) ? { ...op, error: errores.get(op.op) } : op)));
      guardar('productos', r.productos);
      guardar('grabado', r.grabado);
      guardar('pendientes', r.pendientes || null);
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
  $('cuentas').hidden = true;
  if (!conectado) { $('barra').hidden = true; return; }
  pintarEstado();
  pintarProductos();
  pintarBarra();
  pintarCuentas();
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
  const tarjetas = (lista) => lista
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
    });
  // Lo que no tiene stock va al final, según la planilla.
  const hay = (p) => quedan(p) > 0;
  const sin = tarjetas(productos.filter((p) => !hay(p)));
  $('productos').replaceChildren(...tarjetas(productos.filter(hay)), ...(sin.length ? [el('h2', { textContent: 'Sin stock' }), ...sin] : []));
}

function pintarBarra() {
  const n = carrito.reduce((s, i) => s + i.cantidad, 0);
  $('barra').hidden = !n;
  if (!n) limpiarVenta();
  guardarBorrador();
  $('vaciar').textContent = 'Vaciar';
  $('abrir').textContent = `Ver venta (${n}) · ${pesos(totalFinal())}`;
}

function agregar(p) {
  seleccionado = '';
  const igual = carrito.find((i) => i.producto === p.nombre && !i.grabado && !i.detalle) || carrito.find((i) => i.producto === p.nombre && !i.grabado);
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
  pintarProductos();
  pintarBarra();
}

function pintarVenta() {
  const productos = leer('productos', []);
  const grabado = leer('grabado', 10000);
  $('items').replaceChildren(...carrito.map((i) => {
    const nombre = i.producto.trim();
    const p = productos.find((x) => x.nombre === i.producto);
    const cambiar = (n) => {
      i.cantidad = Math.min(n, 1000);
      if (!i.cantidad) carrito = carrito.filter((x) => x !== i);
      pintarProductos();
      pintarBarra();
      if (carrito.length) pintarVenta(); else $('d-venta').close();
    };
    const boton = (texto, ayuda, d) => {
      const b = el('button', { type: 'button', textContent: texto, onclick: () => cambiar(i.cantidad + d) });
      b.setAttribute('aria-label', ayuda + ' ' + nombre);
      return b;
    };
    const precio = el('input', { inputMode: 'numeric', value: i.precio.toLocaleString('es-AR'), onfocus() { this.select(); } });
    precio.setAttribute('aria-label', 'Precio por unidad de ' + nombre);
    precio.oninput = () => {
      i.precio = Number(precio.value.replace(/\D/g, '').slice(0, 9));
      ceroConfirmado = false;
      pintarTotales();
    };
    precio.onblur = () => { precio.value = i.precio.toLocaleString('es-AR'); };
    const cantidad = el('input', { className: 'n', inputMode: 'numeric', value: i.cantidad, onfocus() { this.select(); } });
    cantidad.setAttribute('aria-label', 'Cantidad de ' + nombre);
    // Vacío o cero mientras se escribe no borra el producto: para eso está el −.
    cantidad.onchange = () => cambiar(numero(cantidad) || i.cantidad);
    const tilde = el('input', { type: 'checkbox', checked: !!i.grabado, onchange() { i.grabado = this.checked ? grabado : 0; pintarTotales(); } });
    const caja = el('div', { className: 'item' }, el('b', { textContent: nombre }),
      el('div', { className: 'fila' }, boton('−', 'Sacar un', -1), cantidad, boton('+', 'Sumar un', 1), precio));
    if (categoriaDe(nombre) !== 'Yerbas') caja.append(el('label', { className: 'tilde' }, tilde, `Con grabado (+${pesos(grabado)} cada uno)`));
    const opciones = colores(p?.detalle || '');
    if (opciones.length) {
      const elegidos = i.detalle ? i.detalle.split(', ') : [];
      caja.append(el('div', { className: 'chips colores' }, ...opciones.map((c) => {
        const b = el('button', { type: 'button', textContent: c, onclick: () => {
          const otros = elegidos.filter((x) => x !== c);
          // Con una sola unidad se elige un color; con más, pueden ser varios.
          i.detalle = (elegidos.includes(c) ? otros : i.cantidad > 1 ? [...otros, c] : [c]).join(', ');
          pintarVenta();
        } });
        b.setAttribute('aria-pressed', elegidos.includes(c));
        return b;
      })));
    } else {
      const detalle = el('input', { value: i.detalle, placeholder: 'Color o detalle (opcional)', maxLength: 80, autocomplete: 'off', oninput() { i.detalle = this.value.trim(); guardarBorrador(); } });
      detalle.setAttribute('aria-label', 'Color o detalle de ' + nombre);
      caja.append(detalle);
    }
    if (p && quedan(p) < enCarrito(i.producto)) {
      caja.append(el('p', { className: 'ojo', textContent: `Según la planilla quedan ${quedan(p)}. Se anota igual, pero revisá el stock.` }));
    }
    return caja;
  }));
  $('pagos').replaceChildren(...PAGOS.map((f) => {
    const b = el('button', { type: 'button', textContent: f, onclick: () => { pago = pago === f ? '' : f; $('v-error').textContent = ''; pintarVenta(); } });
    b.setAttribute('aria-pressed', pago === f);
    return b;
  }));
  pintarTotales();
}

function pintarTotales() {
  $('guardar').textContent = 'Guardar venta · ' + pesos(totalFinal());
  if (!ceroConfirmado && $('v-error').dataset.cero) falta('');
  pintarDeuda();
  pintarDescuento();
  pintarBarra();
}

function pintarDeuda() {
  const pendiente = pago === 'Pendiente';
  $('deuda').hidden = !pendiente;
  // El nombre es un solo campo: si queda debiendo, pasa a estar a la vista.
  if (pendiente) $('deuda').prepend($('l-cliente'));
  else $('t-mas').after($('l-cliente'));
  $('t-mas').textContent = pendiente ? 'Nota (opcional)' : 'Cliente y nota (opcional)';
  if (!pendiente) return;
  const deuda = deudaDeLaVenta();
  $('cuotas').replaceChildren(...[1, 2, 3].map((n) => {
    const b = el('button', { type: 'button', textContent: n === 1 ? 'Todo junto' : n + ' cuotas', onclick: () => { cuotas = n; pintarTotales(); } });
    b.setAttribute('aria-pressed', cuotas === n);
    return b;
  }));
  $('p-resumen').textContent = (cuotas > 1 ? `${cuotas} cuotas de ${pesos(deuda.cuota)}. ` : '') + `Queda debiendo ${pesos(Math.max(deuda.debe, 0))}.`;
}

function falta(texto, donde) {
  $('v-error').textContent = texto;
  $('v-error').dataset.cero = '';
  donde?.scrollIntoView({ block: 'center' });
}

// Devuelve true si la venta se puede guardar; si no, avisa qué falta.
function ventaCompleta() {
  if (!pago) return falta('Elegí cómo pagó.', $('pagos'));
  if (pago === 'Pendiente') {
    if (!$('v-cliente').value.trim()) { falta('Poné el nombre de quién te queda debiendo.'); $('v-cliente').focus(); return false; }
    if (deudaDeLaVenta().debe <= 0) return falta('Si ya te dio todo, elegí con qué pagó en vez de "Pendiente".', $('pagos'));
  }
  const enCero = carrito.filter((i) => !i.precio);
  if (enCero.length && !ceroConfirmado) {
    falta(`${enCero.map((i) => i.producto.trim()).join(', ')}: precio $0. Si es un regalo, tocá Guardar otra vez.`);
    $('v-error').dataset.cero = '1';
    ceroConfirmado = true;
    return false;
  }
  return true;
}

function limpiarVenta() {
  limpiarDescuento();
  pago = '';
  cuotas = 1;
  ceroConfirmado = false;
  falta('');
  for (const campo of ['v-cliente', 'v-nota', 'p-dado', 'p-cuando']) $(campo).value = '';
  $('v-empresa').checked = $('mas').open = false;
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
function guardarVenta() {
  if (!carrito.length || !ventaCompleta()) return;
  const deuda = pago === 'Pendiente' ? deudaDeLaVenta() : null;
  const dado = deuda ? numero($('p-dado')) : 0;
  const forma = deuda ? textoDeuda(deuda) : pago;
  const rebaja = montoDescuento();
  const notas = [$('v-nota').value.trim()];
  if (dado) notas.unshift(`Dio ${pesos(dado)} al comprar`);
  if (rebaja) notas.unshift(`Descuento de ${pesos(rebaja)} (la venta pasó de ${pesos(total(carrito))} a ${pesos(totalFinal())})`);
  const venta = {
    id: nuevoId(), fecha: hoy(), items: repartir(carrito, conDescuento(), rebaja), pago: forma,
    cliente: $('v-cliente').value.trim(), tipoCliente: $('v-empresa').checked ? 'Empresa' : 'Particular', nota: notas.filter(Boolean).join('. '),
  };
  try {
    encolar({ tipo: 'venta', venta, deuda });
  } catch {
    avisar('El celular no tiene lugar para guardar la venta. Anotala aparte.');
    return;
  }
  // La venta ya está en la cola: si el historial no entra, igual hay que cerrarla para que no se anote dos veces.
  let enHistorial = true;
  try {
    guardar('historial', [{ id: venta.id, hora: Date.now(), items: venta.items, cliente: venta.cliente, pago: forma }, ...leer('historial', [])].slice(0, MAX_HISTORIAL));
  } catch { enHistorial = false; }
  carrito = [];
  $('d-venta').close();
  avisar(!enHistorial ? 'Venta guardada, pero el celular está lleno: no va a salir en tu lista.' : navigator.onLine ? 'Venta guardada' : 'Venta guardada en el celular. Se sube cuando haya señal.');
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
    const sinAnular = cola.find((o) => o.tipo === 'anular' && o.id === v.id && o.error);
    const estado = sinAnular ? 'No se pudo anular: ' + sinAnular.error : v.anulada ? 'Anulada' : op?.error ? 'No se pudo anotar: ' + op.error : op ? 'Falta subir' : 'En la planilla';
    const fila = el('div', { className: 'reg' }, el('div', {},
      el('p', { textContent: resumir(v.items) }),
      el('small', { className: sinAnular || (op?.error && !v.anulada) ? 'mal' : '', textContent: [pesos(total(v.items)), v.cliente, v.pago, fecha(v.hora), estado].filter(Boolean).join(' · ') })));
    if (sinAnular) fila.append(el('button', { type: 'button', textContent: 'Dejarla', onclick: () => dejarAnotada(v.id) }));
    else if (!v.anulada) fila.append(el('button', { type: 'button', textContent: 'Anular', onclick: function () { anular(v.id, this); } }));
    return fila;
  }) : [el('p', { className: 'vacio', textContent: 'Todavía no anotaste ventas desde este celular.' })]));
  // Un pago que la planilla rechazó se muestra acá para poder descartarlo.
  $('historial').prepend(...cola.filter((o) => o.tipo === 'pagar' && o.error).map((o) => el('div', { className: 'reg' },
    el('div', {}, el('p', { textContent: `Pago de ${pesos(o.monto)}` }), el('small', { className: 'mal', textContent: 'No se pudo anotar: ' + o.error })),
    el('button', { type: 'button', textContent: 'Descartar', onclick: () => { guardar('cola', leer('cola', []).filter((x) => x.op !== o.op)); pintar(); } }))));
}

function anular(id, boton) {
  if (!boton.dataset.seguro) {
    boton.dataset.seguro = '1';
    boton.textContent = '¿Seguro?';
    return;
  }
  // La venta queda en la cola aunque falte subir: si ya había llegado, la anulación la borra.
  const rechazada = leer('cola', []).some((o) => o.tipo === 'venta' && o.venta.id === id && o.error);
  encolar({ tipo: 'anular', id });
  guardar('historial', leer('historial', []).map((v) => (v.id === id ? { ...v, anulada: true, rechazada } : v)));
  // Si la planilla la había rechazado, no hace falta insistir.
  guardar('cola', leer('cola', []).filter((o) => !(o.tipo === 'venta' && o.venta.id === id && o.error)));
  pintar();
  subir();
}

// La planilla no pudo anular la venta y se prefiere que siga anotada.
function dejarAnotada(id) {
  guardar('cola', leer('cola', []).filter((o) => !(o.tipo === 'anular' && o.id === id)));
  guardar('historial', leer('historial', []).map((v) => (v.id === id ? { ...v, anulada: false } : v)));
  pintar();
}

// ---------- Cuentas pendientes ----------
let cobrando = null; // { id, monto, forma } de la cuenta que se está anotando.
function pintarCuentas() {
  // Si la planilla todavía tiene el código viejo no manda la lista, y la sección no aparece.
  const disponible = leer('pendientes', null) !== null;
  const lista = disponible ? cuentas() : [];
  $('cuentas').hidden = !disponible;
  $('cuentas').textContent = lista.length ? `Cuentas (${lista.length})` : 'Cuentas';
  if (!$('d-cuentas').open) return;
  $('k-total').textContent = lista.length ? 'En total te deben ' + pesos(lista.reduce((s, c) => s + c.debe, 0)) + '.' : 'Nadie te debe nada.';
  $('k-lista').replaceChildren(...lista.map((c) => {
    const nombre = c.cliente || 'Sin nombre';
    const datos = [c.debe < c.total && 'de ' + pesos(c.total), c.cuotas > 1 && `${c.cuotas} cuotas de ${pesos(c.cuota)}`, c.cuando && 'paga el ' + c.cuando].filter(Boolean).join(' · ');
    const caja = el('div', { className: 'cuenta-p' },
      el('div', { className: 'cab' }, el('b', { textContent: nombre }), el('b', { textContent: 'Debe ' + pesos(c.debe) })),
      el('p', { textContent: [datos, `${c.detalle} (${c.fecha})`].filter(Boolean).join('. ') }));
    if (cobrando?.id !== c.id) {
      caja.append(el('button', { type: 'button', className: 'secundario', textContent: 'Me pagó', onclick: () => {
        cobrando = { id: c.id, monto: Math.min(c.cuota > 0 && c.cuotas > 1 ? c.cuota : c.debe, c.debe), forma: '' };
        pintarCuentas();
      } }));
      return caja;
    }
    const error = el('p', { className: 'error' });
    error.setAttribute('role', 'alert');
    const monto = el('input', { inputMode: 'numeric', value: cobrando.monto.toLocaleString('es-AR'), onfocus() { this.select(); }, oninput() { cobrando.monto = numero(this); } });
    caja.append(el('label', {}, '¿Cuánto te dio?', monto),
      el('div', { className: 'chips' }, ...PAGOS.slice(0, 3).map((f) => {
        const b = el('button', { type: 'button', textContent: f, onclick: () => { cobrando.forma = f; pintarCuentas(); } });
        b.setAttribute('aria-pressed', cobrando.forma === f);
        return b;
      })), error,
      el('div', { className: 'dos' },
        el('button', { type: 'button', className: 'secundario', textContent: 'Cancelar', onclick: () => { cobrando = null; pintarCuentas(); } }),
        el('button', { type: 'button', className: 'principal', textContent: 'Anotar pago', onclick: () => {
          if (!cobrando.monto || cobrando.monto > c.debe) { error.textContent = `Poné un monto entre $1 y ${pesos(c.debe)}.`; return; }
          if (!cobrando.forma) { error.textContent = 'Elegí con qué te pagó.'; return; }
          encolar({ tipo: 'pagar', ...cobrando, fecha: hoy() });
          avisar(`Pago de ${nombre} anotado`);
          cobrando = null;
          pintar();
          subir();
        } })));
    return caja;
  }));
}

// ---------- Ventanas y botón "atrás" ----------
// Cada ventana suma un paso al historial: "atrás" la cierra en vez de salir de la app.
function abrirVentana(d) {
  d.showModal();
  if (!history.state?.ventana) history.pushState({ ventana: true }, '');
}
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('close', () => {
  if (history.state?.ventana) history.back();
}));
window.addEventListener('popstate', () => document.querySelector('dialog[open]')?.close());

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
      guardar('pendientes', r.pendientes || null);
      guardar('actualizado', Date.now());
      if (!enSafari) history.replaceState(null, '', location.pathname);
      navigator.storage?.persist?.();
      pintar();
      ofrecerInstalar();
    }
  } catch {
    error(navigator.onLine ? 'No pude conectar. Revisá el link y que al publicar el código hayas elegido acceso para cualquier persona.' : 'Para conectar por primera vez hace falta internet.');
  }
  $('c-ok').disabled = false;
  $('c-ok').textContent = 'Conectar';
}

const linkConectado = () => location.origin + location.pathname + '#c=' + codificar(leer('conexion', null));

async function compartir() {
  const link = linkConectado();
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

// ---------- Instalar en iPhone ----------
// El ícono del iPhone no comparte lo guardado en Safari: arranca vacío. Sin manifest, el ícono abre
// la dirección que estaba en pantalla, así que la conexión viaja ahí y la app se conecta sola.
const esIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const enSafari = esIphone && !navigator.standalone; // En el navegador, todavía no desde el ícono.
if (!esIphone) document.head.append(el('link', { rel: 'manifest', href: 'manifest.webmanifest' }));

function mostrarInstalar() {
  history.replaceState(history.state, '', linkConectado());
  const ua = navigator.userAgent;
  const safari = /Version\/\d+.*Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|GSA|OPT\//.test(ua);
  const nuevo = Number((ua.match(/Version\/(\d+)/) || [])[1]) >= 26;
  $('i-pasos').hidden = !safari;
  $('i-copiar').hidden = safari;
  $('i-puntos').hidden = !nuevo;
  $('i-intro').textContent = safari ? 'Ya está conectada. Faltan estos toques:' : 'Para instalarla hay que usar Safari. Copiá el link, abrí Safari y pegalo donde se escribe la dirección.';
  abrirVentana($('d-instalar'));
}

function ofrecerInstalar() {
  if (!enSafari || !leer('conexion', null) || sessionStorage.getItem('vendi.instalar')) return;
  mostrarInstalar();
}

// Con el link de conexión no hay que tocar nada: se conecta sola.
function conectarPorLink() {
  if (leer('conexion', null) || !decodificar(location.hash)) return;
  $('c-url').value = location.href;
  revisarLink();
  $('form-conectar').requestSubmit();
}

// ---------- Arranque ----------
$('form-conectar').addEventListener('submit', conectar);
$('c-url').addEventListener('input', revisarLink);
$('abrir').onclick = () => { $('ajustes').open = false; falta(''); pintarVenta(); abrirVentana($('d-venta')); };
$('cuentas').onclick = () => { cobrando = null; abrirVentana($('d-cuentas')); pintarCuentas(); };
$('vaciar').onclick = vaciar;
$('d-monto').oninput = () => escribirDescuento(numero($('d-monto')));
$('d-total').oninput = () => {
  const queda = numero($('d-total'));
  escribirDescuento(queda ? total(carrito) - queda : 0);
};
$('d-monto').onblur = $('d-total').onblur = () => setTimeout(pintarDescuento);
$('p-dado').oninput = $('p-cuando').onchange = () => { falta(''); pintarTotales(); };
$('p-dado').onblur = () => { const n = numero($('p-dado')); $('p-dado').value = n ? n.toLocaleString('es-AR') : ''; };
$('v-cliente').oninput = () => { falta(''); guardarBorrador(); };
$('v-nota').oninput = $('v-empresa').onchange = guardarBorrador;
$('guardar').onclick = guardarVenta;
$('estado').onclick = () => { pintarHistorial(); $('h-aviso').textContent = ''; abrirVentana($('d-historial')); };
$('actualizar').onclick = () => subir();
$('compartir').onclick = compartir;
$('instalar').hidden = !enSafari;
$('instalar').onclick = () => { $('d-historial').close(); setTimeout(mostrarInstalar, 100); };
$('i-copiar').onclick = async () => {
  try { await navigator.clipboard.writeText(linkConectado()); $('i-copiar').textContent = 'Copiado. Pegalo en Safari'; } catch { $('i-copiar').textContent = 'No pude copiar el link'; }
};
$('d-instalar').addEventListener('close', () => sessionStorage.setItem('vendi.instalar', '1'));
document.querySelectorAll('[data-cerrar]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });

if (history.state?.ventana) history.replaceState(null, '');
recuperarBorrador();
pintar();
subir();
conectarPorLink();
ofrecerInstalar();
window.addEventListener('hashchange', conectarPorLink);
window.addEventListener('online', () => { conectarPorLink(); subir(); });
window.addEventListener('offline', pintarEstado);
document.addEventListener('visibilitychange', () => { if (!document.hidden) subir(); });
setInterval(() => { if (!document.hidden && leer('cola', []).length) subir(); }, 30000);
if ('serviceWorker' in navigator) {
  const habiaVersion = !!navigator.serviceWorker.controller;
  // La app instalada puede quedar días abierta: al volver a ella se fija si hay una versión nueva.
  navigator.serviceWorker.register('sw.js').then((r) => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden && navigator.onLine) r.update().catch(() => {}); });
  });
  // Cuando llega una versión nueva se recarga sola, salvo que haya una venta a medio cargar.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (habiaVersion && !carrito.length && !document.querySelector('dialog[open]')) location.reload();
  });
}
