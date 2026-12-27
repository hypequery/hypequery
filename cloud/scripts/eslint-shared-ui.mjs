export const sharedUiRule = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: {
      control: "Use a shared UI component instead of a raw <{{tag}}> control.",
      corners: "Remove rounded-none overrides; use the shared component's corner styling.",
      cursor:
        "Remove arrow-cursor overrides from clickable controls; use shared interaction styling.",
      typography: "Use the shared control typography instead of monospace uppercase overrides.",
    },
  },
  create(context) {
    const controls = new Set(["button", "input", "select", "textarea", "table"]);
    function checkCorners(node, value) {
      if (typeof value === "string" && /\brounded-none\b/.test(value)) {
        context.report({ node, messageId: "corners" });
      }
      let attribute = node.parent;
      if (node.type === "TemplateElement") attribute = node.parent?.parent?.parent;
      const element =
        attribute?.type === "JSXAttribute" && attribute.name.name === "className"
          ? attribute.parent
          : null;
      if (
        typeof value === "string" &&
        /(?:^|\s)cursor-(?:default|auto)(?:\s|$)/.test(value) &&
        element?.name?.type === "JSXIdentifier" &&
        ["Button", "SelectTrigger", "SelectItem", "TabsTrigger", "RadioGroupItem"].includes(
          element.name.name,
        )
      ) {
        context.report({ node, messageId: "cursor" });
      }
      if (
        typeof value === "string" &&
        /\bfont-mono\b/.test(value) &&
        /\buppercase\b/.test(value) &&
        element?.name?.type === "JSXIdentifier" &&
        ["Button", "Input", "SelectTrigger", "Textarea"].includes(element.name.name)
      ) {
        context.report({ node, messageId: "typography" });
      }
    }
    return {
      JSXOpeningElement(node) {
        if (node.name.type === "JSXIdentifier" && controls.has(node.name.name)) {
          context.report({ node, messageId: "control", data: { tag: node.name.name } });
        }
      },
      Literal(node) {
        checkCorners(node, node.value);
      },
      TemplateElement(node) {
        checkCorners(node, node.value.cooked);
      },
    };
  },
};

const sharedUiPlugin = { rules: { "shared-controls": sharedUiRule } };
export default sharedUiPlugin;

/** Applies to primitives too: page overrides and shared defaults stay flat. */
export const flatUiRule = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: { shadow: "Use flat surfaces: remove shadow styling; use borders and focus rings." },
  },
  create(context) {
    function check(node, value) {
      if (typeof value !== "string") return;
      const utilities = value.split(/\s+/);
      if (
        utilities.some((value) => {
          return (
            (/(:|^)!?(?:shadow|drop-shadow)(?:-|$)/.test(value) &&
              !/(:|^)!?(?:shadow|drop-shadow)-none!?$/.test(value)) ||
            /\[box-shadow:/.test(value)
          );
        })
      )
        context.report({ node, messageId: "shadow" });
    }
    return {
      Literal(node) {
        check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked);
      },
      Property(node) {
        const key = node.key.name ?? node.key.value;
        if (
          key === "boxShadow" &&
          !(node.value.type === "Literal" && ["none", "0", 0].includes(node.value.value))
        )
          context.report({ node, messageId: "shadow" });
      },
    };
  },
};
sharedUiPlugin.rules["flat-surfaces"] = flatUiRule;

export const iconButtonRule = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: { icon: "Use IconButton with required tooltip text for icon-only actions." },
  },
  create(context) {
    const icons = new Set();
    function onlyIcons(element) {
      if (element.type === "JSXSelfClosingElement") return icons.has(element.name.name);
      if (element.type !== "JSXElement") return false;
      if (icons.has(element.openingElement.name.name)) return true;
      const children = element.children.filter(
        (child) => child.type !== "JSXText" || child.value.trim(),
      );
      return children.length > 0 && children.every(onlyIcons);
    }
    return {
      ImportDeclaration(node) {
        if (node.source.value === "@remixicon/react")
          for (const specifier of node.specifiers) icons.add(specifier.local.name);
      },
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "Button") return;
        const size = node.attributes.find(
          (a) => a.type === "JSXAttribute" && a.name.name === "size",
        );
        if (
          (size?.value?.type === "Literal" && size.value.value === "icon") ||
          onlyIcons(node.parent)
        )
          context.report({ node, messageId: "icon" });
      },
    };
  },
};
sharedUiPlugin.rules["icon-buttons"] = iconButtonRule;

/** In-app buttons state their size, so none falls back to the larger default by accident. */
export const buttonSizeRule = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: {
      size: 'State the button size: size="sm" for in-app actions, size="default" only for a button that sets its own shape or sits beside a full-height field.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "Button") return;
        const stated = node.attributes.some(
          (a) => a.type === "JSXSpreadAttribute" || a.name.name === "size",
        );
        if (!stated) context.report({ node, messageId: "size" });
      },
    };
  },
};
sharedUiPlugin.rules["button-size"] = buttonSizeRule;
