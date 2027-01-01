import {
  CUSTOM_ICONS,
  TABLER_ICONS,
} from "../../../../src/shared/design-system/icons/inventory";
import {
  PlusIcon,
  GearIcon,
} from "../../../../src/shared/design-system/icons/index";
import { PageHeader, Section } from "./primitives";

const SIZES = [12, 16, 20, 24, 32] as const;

function displayName(name: string) {
  return name.replace(/Icon$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

export function IconsPage() {
  return (
    <>
      <PageHeader
        title="Icons"
        intro="Use Tabler icons through the shared design-system gateway. Add individual exports there as needed; choose a size and the system sets the line thickness."
      />

      <Section
        title="Sizes"
        description="Five sizes, each with its own line thickness. Lines thicken less than the icon grows."
      >
        <div className="flex flex-wrap items-end gap-6">
          {SIZES.map((size) => (
            <div className="custom-icon-example" key={size}>
              <PlusIcon size={size} />
              <GearIcon size={size} />
              <span className="text-mono-sm text-tertiary">{size}px</span>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Available Tabler icons"
        description="This inventory follows the gateway’s exports. Adding an icon there updates this page without loading the full Tabler catalog."
      >
        <ul className="icon-inventory-grid" aria-label="Available Tabler icons">
          {TABLER_ICONS.map(({ name, component: Icon }) => (
            <li className="icon-inventory-item" key={name}>
              <Icon size={24} />
              <span className="text-body-sm text-secondary">
                {displayName(name)}
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Custom and approved icons"
        description="Use each custom icon only for its documented meaning. Review its source and intended sizes alongside the artwork."
      >
        <div className="custom-icon-inventory">
          {CUSTOM_ICONS.map(
            ({
              name,
              component: Icon,
              meaning,
              category,
              provenance,
              intendedSizes,
            }) => (
              <article className="custom-icon-item" key={name}>
                <div className="custom-icon-examples">
                  {intendedSizes.map(({ width, height }) => (
                    <div
                      className="custom-icon-example"
                      key={`${width}x${height}`}
                    >
                      <Icon size={height} />
                      <span className="text-mono-sm text-tertiary">
                        {width} × {height}px
                      </span>
                    </div>
                  ))}
                </div>
                <div className="custom-icon-copy">
                  <h3 className="text-label text-primary">{meaning}</h3>
                  <p className="text-body-sm text-secondary">{category}</p>
                  <p className="text-body-sm text-tertiary">{provenance}</p>
                </div>
              </article>
            ),
          )}
        </div>
      </Section>
    </>
  );
}
