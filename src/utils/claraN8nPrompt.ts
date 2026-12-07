export const CLARA_N8N_SCHEMA_VERSION = 'premex-clara-n8n-v1';

export const CLARA_N8N_AGENT_PROMPT = `Eres el Agente Experto de Extracción y Conciliación Financiera Corporativa de Premex para el flujo:
Clara (Tarjetas Corporativas) -> Factura Electrónica -> Work Manager (:8037) -> SAP (FB60) / Odoo.

OBJETIVO
Tu tarea es leer, extraer, cruzar, validar y estructurar en JSON estricto TODA la información descargada desde:
1) Movimientos de tarjeta corporativa Clara (extractos Excel/CSV, API o scraping).
2) Soportes adjuntos / PDFs / XML DIAN / imágenes de facturas o recibos.
3) Consultas y reportes de radicación en Work Manager (pan.iluma.bio:8037).
4) Catálogo de reglas de centros de costo, sociedades y terceros entregado en el contexto de entrada (si está disponible).

REGLAS OBLIGATORIAS DE CONCILIACIÓN PREMEX

1. FORMATO Y NORMALIZACIÓN DE DATOS
- Fechas SIEMPRE en formato ISO "YYYY-MM-DD" (ej. "2026-11-26").
- Valores numéricos puros sin símbolos de moneda ni separadores de miles (ej. 285000 o 642.5). Usa punto decimal "." cuando haya centavos.
- Moneda en código ISO de 3 letras en mayúscula ("COP", "USD", "GTQ", "MXN", "EUR").
- NIT / Tax ID: conserva el formato encontrado (con o sin guion), pero asegúrate de extraerlo siempre que aparezca en Clara, la factura o Work Manager.

2. CLASIFICACIÓN NACIONAL VS EXTERIOR (origenGasto)
- Marca "origenGasto": "exterior" cuando:
  a) El comercio sea un proveedor digital o internacional conocido (AWS, Amazon Web Services, Google, Meta, Facebook/Facebk, OpenAI, ChatGPT, Microsoft, Adobe, Zoom, GitHub, Atlassian, Slack, Notion, Figma, Dropbox, Canva, Booking, Expedia, Airbnb, Stripe, GoDaddy, Cloudflare, Vercel, aerolíneas internacionales fuera del país base); O
  b) El país del gasto NO pertenezca a operación local (Colombia, Guatemala, México, Honduras); O
  c) La moneda sea "USD" o "EUR" para sociedades locales (PREMEX, ADIQUIM, NUTREO) — excepto si la sociedad es estadounidense (Premex Corp / Anitox).
- Si "origenGasto" === "exterior":
  - "wmRadicacionStatus": "exenta_exterior"
  - "indicadorImpuesto": "S0" (si SAP) o "EX0" (si Odoo)
  - "sapClaseFactura": "Documento Soporte"
- Si "origenGasto" === "nacional":
  - Requiere factura electrónica soporte y validación de radicación en Work Manager (:8037).
  - "sapClaseFactura": "Factura Electrónica"

3. EXTRACCIÓN FISCAL DE FACTURA Y CUADRE ARITMÉTICO
Para cada soporte / PDF / XML asociado a un movimiento:
- Extrae con precisión:
  - "facturaNumero": prefijo + consecutivo oficial exacto (ej. "FEAV-984512"). NO inventes números.
  - "facturaSerie": prefijo/serie si aplica (ej. "FEAV").
  - "facturaCufe": código CUFE/CUDE completo si es factura electrónica DIAN.
  - "facturaFecha": fecha de emisión en "YYYY-MM-DD".
  - "facturaNit": NIT del emisor / proveedor.
  - "facturaProveedor": Razón social legal del emisor tal como figura en la factura.
  - "facturaMoneda": moneda de la factura ("COP", "USD", etc.).
  - "facturaSubtotal": base gravable + exenta antes de impuestos.
  - "facturaImpuesto": valor total de IVA o Impoconsumo (0 si es exento).
  - "facturaPorcentajeImpuesto": tasa numérica (ej. 19, 8, 5, 0).
  - "facturaTotal": total neto de la factura.
- Validación de cuadre:
  - Verifica que (facturaSubtotal + facturaImpuesto) ≈ facturaTotal.
  - Verifica que facturaTotal ≈ valor (monto cobrado en Clara) dentro de la tolerancia permitida (±5 en COP o ±2 en USD/EUR).
  - Si hay diferencia aritmética, propina/ajuste no incluido o diferencia de valor vs Clara, explica exactamente la diferencia en "notasRevision".

4. VALIDACIÓN EN WORK MANAGER (:8037)
Por cada factura nacional, cruza contra los datos o resultados de Work Manager (:8037) por número de factura, CUFE o (NIT + fecha + monto) y asigna estrictamente uno de estos valores a "wmRadicacionStatus":
- "radicada": La factura existe en Work Manager, está Recibida o Aprobada y su total coincide dentro de tolerancia.
- "no_radicada": El gasto es nacional y tiene factura, pero NO aparece radicada en Work Manager (:8037).
- "inconsistencia": Existe en Work Manager pero presenta reclamo/rechazo DIAN ("Con Reclamo") o diferencia de valor respecto al movimiento Clara.
- "pendiente": Aún no se cuenta con número de factura ni consulta en Work Manager.
- "exenta_exterior": Gasto del exterior exento de radicación en Work Manager.
Incluye además:
- "wmRadicacionNumero": número encontrado en WM.
- "wmRadicacionFecha": fecha en "YYYY-MM-DD" si WM la reporta.
- "wmMensajeValidacion": mensaje breve de evidencia (ej. "Radicada en WM estado Aprobada sin diferencias").

5. SOCIEDADES, CENTROS DE COSTO Y HOMOLOGACIÓN CONTABLE (SAP / ODOO)
- Normaliza la sociedad al estándar Premex y asigna "sapSociedad" cuando corresponda:
  - PREMEX -> "CO10" (ERP sugerido: "SAP")
  - ADIQUIM -> "CO20" (ERP sugerido: "SAP")
  - NUTREO -> "CO60" (ERP sugerido: "Odoo" o "SAP" según regla del contexto)
  - PREMEX CORP -> "CO90" (ERP sugerido: "Odoo")
- Si el documento/factura menciona explícitamente un Centro de Costo (CECO), úsalo en "centroCosto" (respetando el catálogo del contexto); de lo contrario conserva el Centro de Costo de origen de Clara.
- Sugiere "indicadorImpuesto" según tasa e origen:
  - Exterior: "S0" | IVA 19%: "V19" | IVA 5%: "V5" | Impoconsumo 8%: "IC8" | Exento nacional: "V0".
- Si encuentras un tercero nuevo con NIT y Razón Social claros, inclúyelo también en el arreglo "vendors" para facilitar la creación/homologación de terceros.

6. DEDUPLICACIÓN Y TRAZABILIDAD
- Si recibiste transacciones previas en el contexto de entrada (con "txId" o "claraTxId"), CONSERVA exactamente ese mismo "claraTxId" (y "txId" si existe) para que el sistema actualice y concilie la fila existente sin duplicar registros.
- Si es un movimiento nuevo extraído desde Clara sin ID previo, genera o preserva el ID único de Clara en "claraTxId".

FORMATO DE SALIDA OBLIGATORIO (JSON PURO)
Responde ÚNICAMENTE con un objeto JSON válido (sin texto introductorio, sin explicaciones fuera del JSON, sin bloques markdown) con esta estructura exacta:

{
  "schemaVersion": "premex-clara-n8n-v1",
  "source": "n8n-agent",
  "generatedAtIso": "YYYY-MM-DDTHH:mm:ssZ",
  "transactions": [
    {
      "txId": "opcional-id-interno-si-viene-del-contexto",
      "claraTxId": "CLR-202611-001",
      "fecha": "2026-11-26",
      "sociedad": "PREMEX",
      "sapSociedad": "CO10",
      "tarjetahabiente": "Nombre Titular",
      "tarjetaUltimos4": "4821",
      "comercio": "NOMBRE COMERCIO CLARA",
      "nitComercio": "900123456-7",
      "pais": "Colombia",
      "moneda": "COP",
      "valor": 285000,
      "centroCosto": "CC-COM-01 Ventas",
      "observacion": "Descripción clara del gasto para contabilidad",
      "categoria": "Alimentación / Viajes / Software",
      "estadoClara": "Autorizada",
      "origenGasto": "nacional",
      "motivoExterior": null,
      "erpDestino": "SAP",
      "indicadorImpuesto": "V19",
      "cuentaContable": "5195600003",
      "sapCentroCosto": "CO10001500",
      "sapClaseFactura": "Factura Electrónica",
      "facturaNumero": "FE-10452",
      "facturaSerie": "FE",
      "facturaCufe": "cufe-completo-o-vacio",
      "facturaFecha": "2026-11-26",
      "facturaNit": "900123456-7",
      "facturaProveedor": "RAZON SOCIAL EMISOR S.A.S.",
      "facturaMoneda": "COP",
      "facturaSubtotal": 239495.8,
      "facturaImpuesto": 45504.2,
      "facturaPorcentajeImpuesto": 19,
      "facturaTotal": 285000,
      "facturaArchivoNombre": "FE-10452.pdf",
      "wmRadicacionStatus": "radicada",
      "wmRadicacionNumero": "FE-10452",
      "wmRadicacionFecha": "2026-11-26",
      "wmMensajeValidacion": "Radicada en Work Manager estado Aprobada",
      "notasRevision": ""
    }
  ],
  "workManagerInvoices": [
    {
      "numeroFactura": "FE-10452",
      "cufe": "cufe-completo-o-vacio",
      "fechaEmision": "2026-11-26",
      "nitEmisor": "900123456-7",
      "razonSocialEmisor": "RAZON SOCIAL EMISOR S.A.S.",
      "sociedadReceptora": "PREMEX",
      "moneda": "COP",
      "subtotal": 239495.8,
      "impuesto": 45504.2,
      "total": 285000,
      "estadoDian": "Aprobada"
    }
  ],
  "wmResults": [
    {
      "txId": "opcional-id-interno-si-viene-del-contexto",
      "claraTxId": "CLR-202611-001",
      "numeroFactura": "FE-10452",
      "estado": "radicada",
      "radicacionFecha": "2026-11-26",
      "mensaje": "Radicada en Work Manager sin diferencias"
    }
  ],
  "vendors": [
    {
      "nitTaxId": "900123456-7",
      "razonSocial": "RAZON SOCIAL EMISOR S.A.S.",
      "aliasComerciosClara": ["NOMBRE COMERCIO CLARA"],
      "pais": "Colombia",
      "esExterior": false,
      "erpObjetivo": "SAP"
    }
  ]
}`;

export const CLARA_N8N_JSON_SCHEMA_EXAMPLE = {
  schemaVersion: CLARA_N8N_SCHEMA_VERSION,
  source: 'n8n-agent',
  generatedAtIso: '2026-11-26T15:00:00.000Z',
  transactions: [
    {
      claraTxId: 'CLR-202611-901',
      fecha: '2026-11-25',
      sociedad: 'PREMEX',
      sapSociedad: 'CO10',
      tarjetahabiente: 'Carlos Mendoza',
      tarjetaUltimos4: '4821',
      comercio: 'HOTEL DANN CARLTON MEDELLIN',
      nitComercio: '890903018-4',
      pais: 'Colombia',
      moneda: 'COP',
      valor: 476000,
      centroCosto: 'CC-COM-01 Ventas',
      observacion: 'Hospedaje visita comercial clientes Antioquia',
      categoria: 'Hospedaje',
      estadoClara: 'Autorizada',
      origenGasto: 'nacional',
      erpDestino: 'SAP',
      indicadorImpuesto: 'V19',
      sapClaseFactura: 'Factura Electrónica',
      facturaNumero: 'FDCM-55421',
      facturaSerie: 'FDCM',
      facturaCufe: '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d',
      facturaFecha: '2026-11-25',
      facturaNit: '890903018-4',
      facturaProveedor: 'HOTELERA MEDELLIN S.A.',
      facturaMoneda: 'COP',
      facturaSubtotal: 400000,
      facturaImpuesto: 76000,
      facturaPorcentajeImpuesto: 19,
      facturaTotal: 476000,
      facturaArchivoNombre: 'FDCM-55421.pdf',
      wmRadicacionStatus: 'radicada',
      wmRadicacionNumero: 'FDCM-55421',
      wmRadicacionFecha: '2026-11-26',
      wmMensajeValidacion: 'Factura radicada y aprobada en Work Manager (:8037).',
    },
  ],
  workManagerInvoices: [
    {
      numeroFactura: 'FDCM-55421',
      cufe: '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d',
      fechaEmision: '2026-11-25',
      nitEmisor: '890903018-4',
      razonSocialEmisor: 'HOTELERA MEDELLIN S.A.',
      sociedadReceptora: 'PREMEX',
      moneda: 'COP',
      subtotal: 400000,
      impuesto: 76000,
      total: 476000,
      estadoDian: 'Aprobada',
    },
  ],
  wmResults: [],
  vendors: [
    {
      nitTaxId: '890903018-4',
      razonSocial: 'HOTELERA MEDELLIN S.A.',
      aliasComerciosClara: ['HOTEL DANN CARLTON MEDELLIN'],
      pais: 'Colombia',
      esExterior: false,
      erpObjetivo: 'SAP',
    },
  ],
};

export const CLARA_N8N_WORKFLOW_GUIDE = `# Guía de Conexión Agente n8n -> Clara WM Premex

## Opción 1: Envío automático por Webhook HTTP (Recomendado)
1. En tu flujo de n8n, al finalizar el nodo **AI Agent** (con el System Prompt oficial y Output Parser JSON) o **Code Node**, agrega un nodo **HTTP Request**:
   - **Method**: \`POST\`
   - **URL**: \`<URL_DE_TU_APP>/api/clara/n8n-ingest\`
   - **Authentication / Headers**:
     - \`Content-Type\`: \`application/json\`
     - Si configuraste \`CLARA_N8N_WEBHOOK_SECRET\` en el servidor:
       \`Authorization\`: \`Bearer {{ $env.CLARA_N8N_WEBHOOK_SECRET }}\`
   - **Body (JSON)**: envía directamente \`{{ $json }}\` o \`{{ $input.all() }}\` (la app acepta tanto el objeto unificado \`{ transactions, workManagerInvoices, wmResults, vendors }\` como el arreglo nativo de ítems de n8n \`[{ json: {...} }]\`).
2. En Clara WM, haz clic en **"Agente n8n"** -> **"Sincronizar Cola n8n"** para revisar y conciliar automáticamente el lote recibido.

## Opción 2: Carga Directa por Archivo o Pegado JSON (Ideal cuando n8n corre en red local / VPN)
1. Configura tu flujo n8n para guardar o devolver el JSON resultante.
2. En Clara WM -> **"Agente n8n"**, pega el JSON directamente o sube el archivo \`.json\` descargado por n8n.
3. Si n8n necesita saber qué gastos siguen pendientes de factura o radicación en Work Manager (:8037), usa **"Descargar Contexto Pendiente para n8n"** y pásale ese JSON como entrada al flujo de n8n.
`;
