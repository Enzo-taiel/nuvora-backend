-- Funcionalidades iniciales de NUVORA.
-- Los precios son los publicados en la web: $22.000 / $15.000 / $12.000 por mes.

INSERT INTO features (code, name, description, price_monthly, sort_order)
VALUES
  (
    'tienda',
    'Tienda online',
    'Catálogo disponible las 24 horas, con carrito, checkout y medios de pago.',
    22000.00,
    1
  ),
  (
    'ventas',
    'Gestión de ventas',
    'Registro de ventas y clientes, seguimiento de pedidos y resumen de lo vendido.',
    15000.00,
    2
  ),
  (
    'stock',
    'Control de stock',
    'Cantidades actualizadas, avisos de productos bajos y carga desde el celular.',
    12000.00,
    3
  )
ON CONFLICT (code) DO NOTHING;
