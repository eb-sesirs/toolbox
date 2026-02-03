// app/routes/app.proxy.jsx
import { authenticate } from "../shopify.server";

function asTipo(v) {
  const t = String(v || "").toUpperCase();
  return t === "PJ" ? "PJ" : "PF";
}
function onlyDigits(v) {
  return String(v ?? "").replace(/\D+/g, "");
}
function hasValue(v) {
  return v != null && String(v).trim() !== "";
}

export const loader = async () => {
  return Response.json({ message: "Use POST" });
};

export const action = async ({ request }) => {
  try {
    // 1) Autentica como App Proxy (Admin API)
    let admin;
    try {
      const auth = await authenticate.public.appProxy(request);
      admin = auth.admin;
    } catch (e) {
      return Response.json(
        {
          success: false,
          error:
            "Falha na autenticação do App Proxy. Se estiver testando fora do domínio da loja (ex.: 127.0.0.1), o App Proxy pode recusar.",
          details: e?.message || String(e),
        },
        { status: 401 },
      );
    }

    // 2) customerId vindo do proxy + body (fallback)
    const url = new URL(request.url);
    const customerIdFromProxy = url.searchParams.get("logged_in_customer_id");

    let body = {};
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { success: false, error: "Body inválido (esperado JSON)." },
        { status: 400 },
      );
    }

    const customerId = customerIdFromProxy || body.customerId;

    if (!customerId) {
      return Response.json(
        { success: false, error: "CustomerId ausente (cliente não logado?)." },
        { status: 401 },
      );
    }

    // Segurança extra: se veio proxy + body e diverge, bloqueia
    if (
      customerIdFromProxy &&
      body.customerId &&
      String(body.customerId) !== String(customerIdFromProxy)
    ) {
      return Response.json(
        {
          success: false,
          error: "CustomerId do body não confere com o do proxy.",
        },
        { status: 403 },
      );
    }

    const ownerId = `gid://shopify/Customer/${customerId}`;

    // 3) Normaliza campos (aceita nomes antigos e novos)
    const tipoReq = asTipo(body.tipo);

    // você pediu explicitamente: custom.cpf / custom.cnpj
    const cpfReq =
      onlyDigits(body.cpf) ||
      onlyDigits(body.pf_cpf) ||
      onlyDigits(body.custom?.cpf);

    const cnpjReq =
      onlyDigits(body.cnpj) ||
      onlyDigits(body.pj_cnpj) ||
      onlyDigits(body.custom?.cnpj);

    const razaoReq = String(
      body.razao_social || body.razao || body.pj_nome || "",
    ).trim();

    const respReq = String(
      body.responsavel || body.pj_responsavel || "",
    ).trim();

    // 4) Lê estado atual para travar PF/PJ depois de definido
    const readQuery = `
      query ReadCustomer($id: ID!) {
        customer(id: $id) {
          id
          cpf: metafield(namespace: "custom", key: "cpf") { value }
          cnpj: metafield(namespace: "custom", key: "cnpj") { value }
          tipo: metafield(namespace: "custom", key: "tipo_pessoa") { value }
        }
      }
    `;

    const readRes = await admin.graphql(readQuery, {
      variables: { id: ownerId },
    });
    const readJson = await readRes.json();

    const customer = readJson?.data?.customer;
    if (!customer?.id) {
      return Response.json(
        { success: false, error: "Cliente não encontrado." },
        { status: 404 },
      );
    }

    const cpfSaved = onlyDigits(customer?.cpf?.value || "");
    const cnpjSaved = onlyDigits(customer?.cnpj?.value || "");

    // 5) Regra: se já tem CPF, não pode virar PJ / setar CNPJ
    if (hasValue(cpfSaved)) {
      if (tipoReq === "PJ" || hasValue(cnpjReq)) {
        return Response.json(
          {
            success: false,
            error:
              "Tipo já definido como PF (CPF salvo). Não é permitido trocar para PJ.",
          },
          { status: 409 },
        );
      }
    }

    // Regra: se já tem CNPJ, não pode virar PF / setar CPF
    if (hasValue(cnpjSaved)) {
      if (tipoReq === "PF" || hasValue(cpfReq)) {
        return Response.json(
          {
            success: false,
            error:
              "Tipo já definido como PJ (CNPJ salvo). Não é permitido trocar para PF.",
          },
          { status: 409 },
        );
      }
    }

    // Define tipo final coerente
    const tipoFinal = hasValue(cpfSaved)
      ? "PF"
      : hasValue(cnpjSaved)
        ? "PJ"
        : hasValue(cnpjReq)
          ? "PJ"
          : hasValue(cpfReq)
            ? "PF"
            : tipoReq;

    // 6) Monta metafields (só manda os que têm valor)
    const metafields = [];

    // sempre grava tipo_pessoa
    metafields.push({
      ownerId,
      namespace: "custom",
      key: "tipo_pessoa",
      type: "single_line_text_field",
      value: tipoFinal,
    });

    if (tipoFinal === "PF") {
      if (hasValue(cpfReq)) {
        metafields.push({
          ownerId,
          namespace: "custom",
          key: "cpf",
          type: "single_line_text_field",
          value: cpfReq,
        });
      }
    } else {
      if (hasValue(cnpjReq)) {
        metafields.push({
          ownerId,
          namespace: "custom",
          key: "cnpj",
          type: "single_line_text_field",
          value: cnpjReq,
        });
      }
      if (hasValue(razaoReq)) {
        metafields.push({
          ownerId,
          namespace: "custom",
          key: "razao_social",
          type: "single_line_text_field",
          value: razaoReq,
        });
      }
      if (hasValue(respReq)) {
        metafields.push({
          ownerId,
          namespace: "custom",
          key: "responsavel",
          type: "single_line_text_field",
          value: respReq,
        });
      }
    }

    // Se não tem nada além do tipo, não faz mutation
    if (metafields.length === 1) {
      return Response.json({
        success: true,
        saved: false,
        message: "Nada para atualizar (campos vazios).",
        tipoFinal,
      });
    }

    // 7) Salva
    const mutation = `
      mutation SetMetafields($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) {
          metafields { id key namespace value }
          userErrors { field message }
        }
      }
    `;

    const setRes = await admin.graphql(mutation, { variables: { metafields } });
    const setJson = await setRes.json();

    const userErrors = setJson?.data?.metafieldsSet?.userErrors || [];
    if (userErrors.length) {
      return Response.json(
        { success: false, error: "Erro de validação do Shopify", userErrors },
        { status: 400 },
      );
    }

    return Response.json({ success: true, tipoFinal });
  } catch (err) {
    console.error("Proxy ERROR:", err);
    return Response.json(
      { success: false, error: err?.message || String(err) },
      { status: 500 },
    );
  }
};
