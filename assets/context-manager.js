/**
 * Context Manager - PF / PJ
 * Gerencia a persistência de contexto via Cookie e Sincronização com Carrinho (Ajax).
 */

document.addEventListener("DOMContentLoaded", function () {
  const modal = document.getElementById("ContextModal");
  const cookieName = "site_context";

  // 0. Se estiver no EDITOR, pare aqui. O CSS do Liquid cuida da exibição.
  if (document.documentElement.classList.contains("shopify-design-mode")) {
    return;
  }

  // Funções Auxiliares
  function getCookie(name) {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length === 2) return parts.pop().split(";").shift();
  }

  function setCookie(name, value, days) {
    const d = new Date();
    d.setTime(d.getTime() + days * 24 * 60 * 60 * 1000);
    document.cookie = `${name}=${value}; expires=${d.toUTCString()}; path=/; SameSite=Lax`;
  }

  function updateCartAndReload(type) {
    // Feedback visual opcional (cursor de carregamento)
    document.body.style.cursor = "wait";

    fetch(window.Shopify.routes.root + "cart/update.js", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attributes: { [cookieName]: type } }),
    })
      .then(() => {
        window.location.reload();
      })
      .catch((err) => {
        console.error("Erro ao atualizar contexto:", err);
        document.body.style.cursor = "default";
      });
  }

  // --- LÓGICA PRINCIPAL ---

  const currentCookie = getCookie(cookieName);
  const liquidContext = window.cartHasContext; // Variável global do theme.liquid

  // Cenário 1: Usuário tem Cookie, mas o Carrinho está vazio (Ex: Nova sessão ou pós-checkout)
  if (currentCookie && !liquidContext) {
    console.log("Context Manager: Restaurando contexto da sessão anterior...");
    updateCartAndReload(currentCookie);
    return; // Não mostra o modal
  }

  // Cenário 2: Usuário Novo (Sem Cookie e Sem Contexto no Carrinho)
  if (!currentCookie && !liquidContext) {
    if (modal) {
      modal.style.display = "flex"; // MOSTRA O MODAL
    }
  }

  // --- EVENTOS DE CLIQUE ---

  const buttons = document.querySelectorAll("[data-context-type]");
  buttons.forEach((btn) => {
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      const type = this.getAttribute("data-context-type");

      // 1. Salva a escolha permanente
      setCookie(cookieName, type, 30); // 30 dias

      // 2. Atualiza o carrinho e recarrega a página
      updateCartAndReload(type);
    });
  });
});
