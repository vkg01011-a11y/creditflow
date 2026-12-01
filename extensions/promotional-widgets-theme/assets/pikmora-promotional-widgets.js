
(function () {
  if (window.__pikmoraPromotionalWidgetsLoaded) return;
  window.__pikmoraPromotionalWidgetsLoaded = true;
  function digits(currency) {
    try { return new Intl.NumberFormat("en", { style: "currency", currency: currency }).resolvedOptions().maximumFractionDigits; }
    catch (error) { return 2; }
  }
  function moneyFromMinor(value, currency) { return Number(value) / Math.pow(10, digits(currency)); }
  function money(amount, currency) {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency, maximumFractionDigits: digits(currency) }).format(amount);
  }
  function productLine(root) {
    var variantId = root.dataset.variantId, price = Number(root.dataset.variantPrice || 0), variants = [];
    try { variants = JSON.parse(root.dataset.variants || "[]"); } catch (error) {}
    var form = root.closest("main")?.querySelector('form[action*="/cart/add"]') || document.querySelector('form[action*="/cart/add"]');
    var input = form?.querySelector('[name="id"]');
    var quantityInput = form?.querySelector('[name="quantity"]');
    var quantity = Math.max(1, Math.min(999, Number(quantityInput?.value || 1)));
    if (input && input.value) {
      variantId = input.value;
      var selected = variants.find(function (item) { return String(item.id) === String(variantId); });
      if (selected) price = Number(selected.price || price);
    }
    if (!variantId || !price || !Number.isSafeInteger(quantity)) return [];
    return [{variantId:String(variantId),quantity:quantity,lineTotal:moneyFromMinor(price * quantity,root.dataset.currency).toFixed(digits(root.dataset.currency))}];
  }
  function cartLines(root) {
    return Array.from(root.querySelectorAll("[data-pikmora-line]")).map(function (line) {
      return {variantId:line.dataset.variantId,quantity:Number(line.dataset.quantity),lineTotal:moneyFromMinor(Number(line.dataset.lineTotal),root.dataset.currency).toFixed(digits(root.dataset.currency))};
    });
  }
  function render(root,payload) {
    root.replaceChildren();
    if (!payload || !Array.isArray(payload.widgets) || !payload.widgets.length || !payload.estimatedCredit || !payload.currencyCode) return;
    var amount=money(Number(payload.estimatedCredit),payload.currencyCode);
    payload.widgets.forEach(function(widget) {
      var card=document.createElement("article");
      card.className="pikmora-promo-widget pikmora-promo-widget--"+String(widget.style||"CARD").toLowerCase();
      card.style.setProperty("--pkw-accent",widget.accentColor||"#5B21B6");
      card.style.setProperty("--pkw-background",widget.backgroundColor||"#F7F2FC");
      card.style.setProperty("--pkw-text",widget.textColor||"#28183B");
      var heading=document.createElement("h3");heading.className="pikmora-promo-heading";heading.textContent=widget.headline||"Earn Store Credit";card.appendChild(heading);
      var message=document.createElement("p");message.className="pikmora-promo-message";
      message.textContent=String(widget.message||"Complete this order to earn {{credit_amount}}.").replace(/\{\{\s*credit_amount\s*\}\}/g,amount);card.appendChild(message);
      var credit=document.createElement("div");credit.className="pikmora-promo-amount";credit.textContent=amount;card.appendChild(credit);
      if(payload.note){var note=document.createElement("p");note.className="pikmora-promo-footnote";note.textContent=payload.note;card.appendChild(note);}
      root.appendChild(card);
    });
    root.hidden=false;
  }
  async function update(root) {
    var placement=root.dataset.placement,currency=root.dataset.currency||"";
    var lines=placement==="PRODUCT"?productLine(root):cartLines(root);
    if(!lines.length){root.replaceChildren();root.hidden=true;return;}
    var params=new URLSearchParams();params.set("placement",placement);params.set("currencyCode",currency);params.set("lines",JSON.stringify(lines));
    if(placement==="CART"&&root.dataset.orderSubtotal){
      params.set("orderSubtotal",moneyFromMinor(Number(root.dataset.orderSubtotal),currency).toFixed(digits(currency)));
    }
    try{
      var response=await fetch("/apps/pikmora-perks?"+params.toString(),{method:"GET",credentials:"same-origin",headers:{"Accept":"application/json"}});
      if(response.ok) render(root,await response.json());
    }catch(error){root.replaceChildren();root.hidden=true;}
  }
  function init(){
    document.querySelectorAll("[data-pikmora-promo]").forEach(function(root){
      if(root.dataset.initialized==="true")return;
      root.dataset.initialized="true";void update(root);
    });
  }
  document.addEventListener("change",function(event){
    var target=event.target;
    if(!(target instanceof HTMLElement))return;
    var isVariant=target.matches('form[action*="/cart/add"] [name="id"]');
    var isQuantity=target.matches('form[action*="/cart/add"] [name="quantity"]');
    if(!isVariant&&!isQuantity)return;
    document.querySelectorAll('[data-pikmora-promo][data-placement="PRODUCT"]').forEach(function(root){
      if(isVariant){
        root.dataset.variantId=target.value;
        var variants=[];try{variants=JSON.parse(root.dataset.variants||"[]");}catch(error){}
        var variant=variants.find(function(item){return String(item.id)===String(target.value);});
        if(variant)root.dataset.variantPrice=String(variant.price);
      }
      void update(root);
    });
  });
  document.addEventListener("shopify:section:load",init);
  document.addEventListener("shopify:section:reorder",init);
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();
