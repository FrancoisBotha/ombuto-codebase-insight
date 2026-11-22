get "billing", to: "billing#show"
resources :invoices, only: [:index, :show]
