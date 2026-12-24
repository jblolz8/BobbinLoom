export type SetupFormState = {
  name: string;
  setting: string;
  tags: string[];
  allowAdditionalCharacters: boolean;
  generateOpeningChoices: boolean;
  openingMode: "quick" | "fleshedOut";
  /** The text connection this playthrough is generated with; "" follows whichever
   *  connection is active. Persisted in the provider registry, not here — the modal
   *  reads it back on open. */
  providerId: string;
};

export const defaultSetupForm: SetupFormState = {
  name: "",
  setting: "",
  tags: [],
  allowAdditionalCharacters: true,
  generateOpeningChoices: false,
  openingMode: "fleshedOut",
  providerId: "",
};
