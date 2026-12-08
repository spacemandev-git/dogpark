/** The system document picker. Resolves with copies of the picked files in the app's temp folder. */
export interface PickedDocument {
  path: string;
  name: string;
  mime: string;
  size: number;
}
export declare function pickDocuments(multiple: boolean): Promise<PickedDocument[]>;
