// Sample notebook for the README screenshot of review.html.
const H = 3600e3, D = 86400e3, N = Date.now();
const base = { target: "tr", url: "https://example.org/gradient-descent", title: "Gradient descent in ten minutes (sample lecture)", ease: 2.5, lapses: 0 };
window.MOCK_VOCAB = [
  { ...base, id: "a", term: "gradient", meaning: "gradyan", note: "Maliyetin en hızlı arttığı yön. Eğitim bunun tersine adım atar.",
    src: "The gradient tells us which way is downhill.",
    tr: "Gradyan bize yokuş aşağının hangi yönde olduğunu söyler.", t: 364, due: N - H, ivl: 0, reps: 0, added: N - 2 * D },
  { ...base, id: "b", term: "learning rate", meaning: "öğrenme oranı", note: "Her adımın büyüklüğü.", src: "The step size is called the learning rate.",
    tr: "Adım büyüklüğüne öğrenme oranı denir.", t: 395, due: N - 2 * H, ivl: 1, reps: 1, added: N - 3 * D },
  { ...base, id: "c", term: "weights", meaning: "ağırlıklar", note: "", src: "Each step moves the weights a little way downhill.", tr: "Her adım ağırlıkları yokuş aşağı biraz ilerletir.", t: 372, due: N + 3 * D, ivl: 3, reps: 2, added: N - 5 * D },
  { ...base, id: "d", term: "loss function", meaning: "kayıp fonksiyonu", note: "", src: "The loss function says how wrong the model is.", tr: "Kayıp fonksiyonu modelin ne kadar yanıldığını söyler.", t: 341, due: N + 8 * D, ivl: 8, reps: 3, added: N - 9 * D },
  { ...base, id: "e", term: "overshoot", meaning: "hedefi aşmak", note: "", src: "Too large a step and you overshoot the valley.", tr: "Adım çok büyükse vadiyi aşarsınız.", t: 402, due: N + 12 * H, ivl: 1, reps: 1, added: N - D },
];
