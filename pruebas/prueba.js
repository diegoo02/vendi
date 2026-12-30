// Prueba Vendí en un celular simulado, con una planilla falsa: nunca toca la de verdad.
// Uso: node pruebas/prueba.js   (necesita Playwright)
const { chromium, devices } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');

const RAIZ = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const servidor = http.createServer((q, r) => {
  let f = path.join(RAIZ, q.url.split('?')[0]);
  if (f.endsWith('/')) f += 'index.html';
  fs.readFile(f, (e, b) => { r.writeHead(e ? 404 : 200, { 'content-type': TIPOS[path.extname(f)] || 'text/plain' }); r.end(b); });
});
const PRODUCTOS = [
  { nombre: 'Imperial Calabaza', detalle: 'Negro', precio: 42000, quedan: 6 },
  { nombre: 'Mate Pampa', detalle: 'Turquesa x2, Lila x1', precio: 18000, quedan: 5 },
  { nombre: 'Yerba BALDO 1kg', detalle: '', precio: 14000, quedan: 1 },
];

let navegador, fallas = 0;
async function caso(nombre, probar) {
  const contexto = await navegador.newContext({ ...devices['Pixel 7'], defaultBrowserType: undefined, serviceWorkers: 'block' });
  // La planilla falsa: "rechazar" decide qué operaciones devuelve con error.
  const planilla = { ops: [], rechazar: () => null, caida: false };
  await contexto.route('https://script.google.com/**', (ruta) => {
    if (planilla.caida) return ruta.abort();
    const { ops } = JSON.parse(ruta.request().postData());
    planilla.ops.push(...ops);
    const errores = ops.filter(planilla.rechazar).map((o) => ({ op: o.op, mensaje: 'prueba' }));
    const mal = new Set(errores.map((e) => e.op));
    return ruta.fulfill({ json: { ok: true, hechas: ops.map((o) => o.op).filter((o) => !mal.has(o)), errores, productos: PRODUCTOS, grabado: 10000, pendientes: [] } });
  });
  const p = await contexto.newPage();
  p.setDefaultTimeout(4000);
  const errores = [];
  p.on('pageerror', (e) => errores.push(e.message));
  try {
    await p.goto(`http://localhost:${servidor.address().port}/`);
    await p.fill('#c-url', 'https://script.google.com/macros/s/x/exec');
    await p.fill('#c-clave', 'x');
    await p.click('#c-ok');
    await p.waitForSelector('.prod');
    await probar(p, planilla);
    if (errores.length) throw new Error('error en la página: ' + errores[0]);
    console.log('bien  ' + nombre);
  } catch (e) {
    fallas++;
    console.log('FALLA ' + nombre + '\n      ' + e.message.split('\n')[0]);
  }
  await contexto.close();
}
const igual = (a, b, que) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${que}: dio ${JSON.stringify(a)}, tenía que dar ${JSON.stringify(b)}`); };
const cola = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('vendi.cola') || '[]'));
const tarjeta = (p, nombre) => p.locator('.prod', { hasText: nombre });
async function sumar(p, nombre) {
  await tarjeta(p, nombre).locator('.tocar').click();
  await p.click('.sumar');
}
async function vender(p, nombre, pago = 'Efectivo') {
  await sumar(p, nombre);
  await p.click('#abrir');
  await p.locator('#pagos button', { hasText: pago }).click();
  await p.click('#guardar');
}
async function anularPrimera(p) {
  await p.click('#estado');
  const boton = p.locator('#historial .reg button').first();
  await boton.click();
  await boton.click();
  await p.waitForTimeout(300);
}

const CASOS = {
  'una venta llega una sola vez y con el total justo': async (p, planilla) => {
    await vender(p, 'Imperial');
    await p.waitForTimeout(300);
    const ventas = planilla.ops.filter((o) => o.tipo === 'venta');
    igual(ventas.length, 1, 'ventas');
    igual(ventas[0].venta.items[0].precio, 42000, 'precio');
    igual(await cola(p), [], 'cola');
  },
  'el descuento reparte sin perder un peso': async (p, planilla) => {
    await sumar(p, 'Imperial'); await sumar(p, 'Pampa');
    await p.click('#abrir');
    await p.locator('.item', { hasText: 'Pampa' }).locator('input.n').fill('3');
    await p.click('#t-ajustes');
    await p.fill('#d-total', '77777');
    await p.locator('#pagos button', { hasText: 'Efectivo' }).click();
    await p.click('#guardar');
    await p.waitForTimeout(300);
    const { items } = planilla.ops.find((o) => o.tipo === 'venta').venta;
    igual(items.reduce((s, i) => s + i.cantidad * i.precio, 0), 77777, 'total');
    igual(items.reduce((s, i) => s + i.cantidad, 0), 4, 'unidades');
  },
  'sin señal queda guardada y sube cuando vuelve': async (p, planilla) => {
    planilla.caida = true;
    await vender(p, 'Yerba');
    await p.waitForTimeout(300);
    igual((await cola(p)).length, 1, 'cola sin señal');
    planilla.caida = false;
    await p.click('#estado'); await p.click('#actualizar');
    await p.waitForTimeout(300);
    igual((await cola(p)).length, 0, 'cola al volver');
    igual(planilla.ops.length, 1, 'ventas');
  },
  'con el celular lleno no se anota dos veces': async (p, planilla) => {
    // Entra la venta en la cola pero no en el historial.
    await p.evaluate(() => {
      const real = Storage.prototype.setItem;
      let una = true;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'vendi.historial' && una) { una = false; throw new DOMException('lleno', 'QuotaExceededError'); }
        return real.call(this, k, v);
      };
      window.addEventListener('error', (e) => e.stopImmediatePropagation(), true);
    });
    await vender(p, 'Imperial');
    await p.waitForTimeout(300);
    if (await p.locator('#d-venta').evaluate((d) => d.open)) await p.click('#guardar');
    await p.waitForTimeout(300);
    igual((await cola(p)).length + planilla.ops.length, 1, 'ventas anotadas');
  },
  'si la planilla rechaza una anulación, se ve y se puede resolver': async (p, planilla) => {
    planilla.rechazar = (o) => o.tipo === 'anular';
    await vender(p, 'Imperial');
    await p.waitForTimeout(300);
    await anularPrimera(p);
    const texto = await p.textContent('#historial');
    if (!/no se pudo anular/i.test(texto)) throw new Error('la muestra como anulada aunque sigue en la planilla: ' + texto);
    await p.locator('#historial button', { hasText: 'Dejarla' }).click();
    igual(await cola(p), [], 'cola');
    igual(await p.textContent('#estado'), 'Al día', 'estado');
  },
  'anular una venta rechazada no inventa stock': async (p, planilla) => {
    planilla.rechazar = (o) => o.tipo === 'venta';
    await vender(p, 'Imperial');
    await p.waitForTimeout(300);
    planilla.caida = true;
    await anularPrimera(p);
    igual(await tarjeta(p, 'Imperial').locator('.pie span').last().textContent(), 'quedan 6', 'stock');
  },
  'cobrar una cuenta que falta subir': async (p, planilla) => {
    planilla.caida = true;
    await sumar(p, 'Imperial'); await p.click('#abrir');
    await p.locator('#pagos button', { hasText: 'Pendiente' }).click();
    await p.fill('#v-cliente', 'Ana'); await p.fill('#p-dado', '2000');
    await p.click('#guardar');
    await p.click('#cuentas');
    igual(await p.textContent('#k-total'), 'En total te deben $40.000.', 'deuda');
  },
  'la venta a medio cargar sobrevive a cerrar la app': async (p) => {
    await sumar(p, 'Pampa');
    await p.reload();
    igual(await p.textContent('#abrir'), 'Ver venta (1) · $18.000', 'barra');
  },
};

servidor.listen(0, async () => {
  navegador = await chromium.launch();
  await Promise.all(Object.entries(CASOS).map(([n, f]) => caso(n, f)));
  await navegador.close();
  servidor.close();
  console.log(fallas ? `\n${fallas} con falla` : '\nTodo bien');
  process.exitCode = fallas ? 1 : 0;
});
