import { RuleTester } from "eslint";
import { sharedUiRule, flatUiRule, iconButtonRule, buttonSizeRule } from "./eslint-shared-ui.mjs";

new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("shared-controls", sharedUiRule, {
  valid: [
    "const field = <Input />;",
    "const action = <Button className='w-full' />;",
    "const content = <Table />;",
    "const action = <Button className='disabled:cursor-default' />;",
    "const resize = <Button className='cursor-col-resize' />;",
  ],
  invalid: [
    ...["Button", "SelectTrigger", "SelectItem", "TabsTrigger", "RadioGroupItem"].map((tag) => ({
      code: `const control = <${tag} className='cursor-default' />;`,
      errors: [{ messageId: "cursor" }],
    })),
    {
      code: "const control = <Button className={`h-8 cursor-auto`} />;",
      errors: [{ messageId: "cursor" }],
    },
    {
      code: "const action = <Button className='font-mono uppercase' />;",
      errors: [{ messageId: "typography" }],
    },
    ...["button", "input", "select", "textarea", "table"].map((tag) => ({
      code: `const control = <${tag} />;`,
      errors: [{ messageId: "control" }],
    })),
    {
      code: "const action = <Button className='rounded-none' />;",
      errors: [{ messageId: "corners" }],
    },
    { code: "const classes = `h-9 rounded-none`;", errors: [{ messageId: "corners" }] },
  ],
});

new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("flat-surfaces", flatUiRule, {
  valid: [
    "const input = <Input className='shadow-none focus-visible:ring-2' />;",
    "const style = { boxShadow: 'none' };",
    "const card = <Card className='hover:shadow-none' />;",
  ],
  invalid: [
    ...[
      "shadow",
      "shadow-sm",
      "hover:shadow-xl",
      "shadow-card",
      "drop-shadow-lg",
      "shadow-[0_1px_0_var(--border)]",
      "hover:shadow-[color:var(--border)]",
      "[box-shadow:0_2px_8px_black]",
    ].map((value) => ({
      code: `const control = <Input className='${value}' />;`,
      errors: [{ messageId: "shadow" }],
    })),
    { code: "const control = <div className={`shadow-xl`} />;", errors: [{ messageId: "shadow" }] },
    { code: "const style = { boxShadow: '0 4px 8px black' };", errors: [{ messageId: "shadow" }] },
  ],
});

new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("icon-buttons", iconButtonRule, {
  valid: [
    "const control = <IconButton tooltip='Add'><Plus /></IconButton>;",
    "const control = <Button>Add</Button>;",
  ],
  invalid: [
    {
      code: "const control = <Button size='icon'><Plus /></Button>;",
      errors: [{ messageId: "icon" }],
    },
    {
      code: "import { RiAddLine as Plus } from '@remixicon/react'; const control = <Button><Plus /></Button>;",
      errors: [{ messageId: "icon" }],
    },
    {
      code: "import { RiAddLine as Plus } from '@remixicon/react'; const control = <Button asChild><Link href='/new'><Plus /></Link></Button>;",
      errors: [{ messageId: "icon" }],
    },
  ],
});

new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
}).run("button-size", buttonSizeRule, {
  valid: [
    "const action = <Button size='sm'>Save</Button>;",
    "const action = <Button size='default' className='h-auto'>Row</Button>;",
    "const action = <Button size={compact ? 'sm' : 'default'}>Save</Button>;",
    "const action = <Button {...props}>Save</Button>;",
    "const action = <IconButton tooltip='Add'><Plus /></IconButton>;",
  ],
  invalid: [
    { code: "const action = <Button>Save</Button>;", errors: [{ messageId: "size" }] },
    {
      code: "const action = <Button variant='outline' className='w-full'>Save</Button>;",
      errors: [{ messageId: "size" }],
    },
  ],
});
