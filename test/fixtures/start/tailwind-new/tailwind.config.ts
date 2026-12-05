export default {
  content: ["./app/**/*.tsx"],
  theme: {
    extend: {
      colors: { ink: "#172b35", paper: "#faf8f2", accent: "#345c49" },
      spacing: { field: "1.5rem", note: "0.75rem" },
      borderRadius: { card: "0.5rem" },
      fontFamily: { sans: ["Inter", "sans-serif"] },
    },
  },
};
