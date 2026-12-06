import { validateFormAndFocus } from "../utils/validation.js";
import { showToast } from "./toast.js";

/**
 * Handles the Homepage Contact Us inquiry form with validation and toast feedback.
 */
export function initContactForm() {
  const form = document.getElementById("contact-form");
  const banner = document.getElementById("contact-banner");
  const submitBtn = document.getElementById("contact-submit");
  if (!form) return;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!validateFormAndFocus(form)) {
      if (banner) {
        banner.dataset.state = "error";
        banner.textContent = "Please complete all required fields before sending your message.";
      }
      return;
    }

    const name = form.contactName.value.trim();
    if (submitBtn) {
      submitBtn.classList.add("is-loading");
      submitBtn.setAttribute("aria-disabled", "true");
    }

    setTimeout(() => {
      if (submitBtn) {
        submitBtn.classList.remove("is-loading");
        submitBtn.removeAttribute("aria-disabled");
      }
      if (banner) {
        banner.dataset.state = "success";
        banner.textContent = `Thank you, ${name}. Your inquiry has been recorded in our contact preview.`;
      }
      showToast({
        title: "Inquiry Received",
        message: `Thanks ${name}, our team will respond shortly.`,
        variant: "success",
      });
      form.reset();
    }, 250);
  });
}
